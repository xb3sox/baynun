/**
 * Issue #736: a workspace-settings update locks the organization row and
 * records an audit event; an audited write takes the audit-chain lock, then
 * the organization row (key share). Both must take them in one order, audit
 * chain first, or the two deadlock (40P01). A store connect (trial claim,
 * then its audit event) and a write that holds the row FOR KEY SHARE (a
 * foreign-key insert) before it audits must not deadlock with them either.
 */
import { afterAll, describe, expect, it } from "vitest";

import { eq, inArray, sql } from "@workspace/db";
import { auditEvent, organization, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { recordAuditEvent } from "../modules/audit/service";
import { claimTrialIdentity } from "../modules/billing/trial-identity";
import { setWorkspaceTranslation } from "../modules/inbox/translation";
import { updateWorkspaceTimeZone } from "../modules/organization/queries/time-zone";
import { updateTwoFactorPolicy } from "../modules/organization/queries/two-factor-policy";
import { updateConversationRetentionDays } from "../modules/privacy/retention";
import { holdAuditChains } from "./audit-chain-hold";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

interface Workspace {
  workspaceId: string;
  actorId: string;
}

interface SettingsUpdate {
  name: string;
  run: (ws: Workspace) => Promise<unknown>;
}

const SETTINGS_UPDATES: SettingsUpdate[] = [
  {
    name: "time zone",
    run: (ws) => updateWorkspaceTimeZone({ ...ws, timeZone: "Europe/Paris" }),
  },
  {
    name: "2FA policy",
    run: (ws) => updateTwoFactorPolicy({ ...ws, requireTwoFactor: true }),
  },
  {
    name: "retention",
    run: (ws) => updateConversationRetentionDays({ ...ws, retentionDays: 180 }),
  },
  {
    name: "inbox translation",
    run: (ws) =>
      setWorkspaceTranslation(
        { workspaceId: ws.workspaceId, userId: ws.actorId },
        true,
      ),
  },
];

afterAll(async () => {
  if (orgIds.length > 0) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length > 0) {
    await db.delete(user).where(inArray(user.id, userIds));
  }
});

describe("org settings and audited writes share one lock order (#736)", () => {
  it.each(SETTINGS_UPDATES)(
    "a $name update and an audited write on one workspace both commit",
    async ({ run }) => {
      const ws = await createWorkspace();
      // The audited write queues on the chain first, the update second
      // (holding the organization row): on release the write gets the chain
      // and then needs the row the update holds.
      const hold = await holdAuditChains([ws.workspaceId]);
      const audited = settle(
        recordAuditEvent({
          workspaceId: ws.workspaceId,
          actorType: "user",
          actorId: ws.actorId,
          action: "integration.connected",
          resourceType: "integration",
          resourceId: generateId(),
        }),
      );
      await hold.waitFor(1);
      const settings = settle(run(ws));
      await hold.waitFor(2);
      hold.release();
      await hold.done;

      const [write, update] = await Promise.all([audited, settings]);
      expect(errorCode(write)).toBeNull();
      expect(errorCode(update)).toBeNull();

      const events = await db
        .select({ action: auditEvent.action })
        .from(auditEvent)
        .where(eq(auditEvent.workspaceId, ws.workspaceId));
      expect(events).toHaveLength(2);
    },
  );

  it.each(SETTINGS_UPDATES)(
    "a $name update and a store connect on one workspace both commit",
    async ({ run }) => {
      const ws = await createWorkspace();
      // Regression guard for the new order (passes on main too): the update
      // queues on the chain first, then the connect. Were the trial claim to
      // lock the organization row before the chain, the update would get the
      // chain, wait on the row, and deadlock with the connect.
      const hold = await holdAuditChains([ws.workspaceId]);
      const settings = settle(run(ws));
      await hold.waitFor(1);
      const connect = settle(
        db.transaction(async (tx) => {
          await claimTrialIdentity(tx, ws.workspaceId, {
            kind: "shopify",
            id: `i736-${generateId()}.myshopify.com`,
          });
          await recordAuditEvent(
            {
              workspaceId: ws.workspaceId,
              actorType: "user",
              actorId: ws.actorId,
              action: "integration.shopify_connected",
              resourceType: "integration",
              resourceId: generateId(),
            },
            tx,
          );
        }),
      );
      await hold.waitFor(2);
      hold.release();
      await hold.done;

      const [update, write] = await Promise.all([settings, connect]);
      expect(errorCode(update)).toBeNull();
      expect(errorCode(write)).toBeNull();
    },
  );

  it.each(SETTINGS_UPDATES)(
    "a $name update does not wait on a key-share holder that audits",
    async ({ run }) => {
      const ws = await createWorkspace();
      let go!: () => void;
      const proceed = new Promise<void>((resolve) => {
        go = resolve;
      });
      let locked!: (pid: number) => void;
      const atLock = new Promise<number>((resolve) => {
        locked = resolve;
      });
      // Regression guard for the new order (passes on main too): with the
      // chain taken first, an update that locked the row FOR UPDATE would
      // wait on this key-share holder while it waits on the chain (40P01).
      // As a foreign-key insert does: the row FOR KEY SHARE, an audit later.
      const keyShare = settle(
        db.transaction(async (tx) => {
          const [self] = await tx.execute<{ pid: number }>(
            sql`select pg_backend_pid() as pid`,
          );
          await tx
            .select({ id: organization.id })
            .from(organization)
            .where(eq(organization.id, ws.workspaceId))
            .for("key share");
          locked(self?.pid ?? 0);
          await proceed;
          await recordAuditEvent(
            {
              workspaceId: ws.workspaceId,
              actorType: "user",
              actorId: ws.actorId,
              action: "integration.connected",
              resourceType: "integration",
              resourceId: generateId(),
            },
            tx,
          );
        }),
      );
      const holderPid = await atLock;
      const progress = { isSettled: false, wasBlocked: false };
      const settings = settle(run(ws)).then((result) => {
        progress.isSettled = true;
        return result;
      });
      // The update must commit while the key-share holder is still open,
      // never waiting on it.
      for (let i = 0; i < 200 && !progress.isSettled; i++) {
        if (await isBlockedBy(holderPid)) {
          progress.wasBlocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const { isSettled, wasBlocked } = progress;
      go();

      const [update, write] = await Promise.all([settings, keyShare]);
      expect(wasBlocked).toBe(false);
      expect(isSettled).toBe(true);
      expect(errorCode(update)).toBeNull();
      expect(errorCode(write)).toBeNull();
    },
  );
});

async function isBlockedBy(pid: number): Promise<boolean> {
  const [row] = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))`,
  );
  return (row?.n ?? 0) > 0;
}

async function createWorkspace(): Promise<Workspace> {
  const workspaceId = generateId();
  const actorId = generateId();
  await db.insert(user).values({
    id: actorId,
    name: "I736",
    email: `i736-${actorId}-${RUN_ID}@example.com`,
    emailVerified: true,
    twoFactorEnabled: true,
  });
  userIds.push(actorId);
  await db.insert(organization).values({
    id: workspaceId,
    name: `I736 ${workspaceId}`,
    slug: `i736-${workspaceId}`.toLowerCase(),
    createdAt: new Date(),
  });
  orgIds.push(workspaceId);
  return { workspaceId, actorId };
}

type Settled = { ok: true } | { ok: false; error: unknown };

function settle(promise: Promise<unknown>): Promise<Settled> {
  return promise.then(
    () => ({ ok: true }) as const,
    (error: unknown) => ({ ok: false, error }) as const,
  );
}

/** The Postgres error code (40P01 for a deadlock), or the message. */
function errorCode(result: Settled): string | null {
  if (result.ok) return null;
  let error: unknown = result.error;
  while (error instanceof Error) {
    if ("code" in error && typeof error.code === "string") return error.code;
    if (!error.cause) return error.message;
    error = error.cause;
  }
  return String(error);
}
