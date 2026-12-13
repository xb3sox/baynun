/**
 * Issue #742: `eraseWorkspace` takes the workspace's audit chain, then
 * deletes the organization row. A transaction that inserts a row with a
 * foreign key to the workspace (the organization row FOR KEY SHARE) and
 * then audits holds the row before the chain: the erase waits on its key
 * share while it waits on the chain (40P01). A store connect (its store
 * identities, then its audit event) and a WhatsApp connect (its channel
 * connection, then its audit event) are two such writes.
 */
import { afterAll, describe, expect, it, vi } from "vitest";

import { asc, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  channelConnection,
  organization,
  shopifyConnection,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import {
  acquireWorkspaceAuditLock,
  acquireWorkspaceEraseGate,
  recordAuditEvent,
  recordCommittedAuditEvent,
} from "../modules/audit/service";
import { claimTrialIdentities } from "../modules/billing/trial-identity";
import { connectShopifyShop } from "../modules/integrations/shopify/connection";
import { eraseWorkspace } from "../modules/privacy/service";
import { holdAuditChains } from "./audit-chain-hold";

// No stored objects: the erase's storage purge lists nothing.
vi.mock("@workspace/storage/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/storage/server")>();
  return {
    ...actual,
    listObjects: async () => ({ paths: [] }),
    deleteObject: async () => undefined,
  };
});

const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];
const shops: string[] = [];

interface Workspace {
  workspaceId: string;
  actorId: string;
}

interface AuditedInsert {
  name: string;
  run: (ws: Workspace) => Promise<unknown>;
}

const AUDITED_INSERTS: AuditedInsert[] = [
  {
    name: "Shopify connect (store identity, then its audit event)",
    run: (ws) => {
      const shop = `i742-${generateId()}.myshopify.com`.toLowerCase();
      shops.push(shop);
      return connectShopifyShop({
        workspaceId: ws.workspaceId,
        userId: ws.actorId,
        shop,
        accessToken: `shpat_${RUN_ID}`,
        authorizedAt: new Date(),
      });
    },
  },
  {
    name: "WhatsApp connect (channel connection, then its audit event)",
    run: async (ws) => {
      const [bot] = await db
        .insert(agent)
        .values({
          workspaceId: ws.workspaceId,
          name: "I742",
          slug: `i742-${generateId()}`.toLowerCase(),
          status: "active",
        })
        .returning({ id: agent.id });
      const phoneNumberId = `i742-${generateId()}`;
      // As the WhatsApp connect route writes it.
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(channelConnection)
          .values({
            workspaceId: ws.workspaceId,
            type: "whatsapp",
            status: "pending",
            agentId: bot!.id,
            phoneNumberId,
            verifyTokenHash: generateId(),
            createdBy: ws.actorId,
          })
          .returning({ id: channelConnection.id });
        await claimTrialIdentities(tx, ws.workspaceId, [
          { kind: "whatsapp", id: phoneNumberId },
        ]);
        await recordAuditEvent(
          {
            workspaceId: ws.workspaceId,
            actorType: "user",
            actorId: ws.actorId,
            action: "whatsapp.connection_created",
            resourceType: "channel_connection",
            resourceId: row!.id,
          },
          tx,
        );
      });
    },
  },
];

afterAll(async () => {
  if (shops.length > 0) {
    await db
      .delete(shopifyConnection)
      .where(inArray(shopifyConnection.shop, shops));
  }
  if (orgIds.length > 0) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length > 0) {
    await db.delete(user).where(inArray(user.id, userIds));
  }
});

describe("workspace erase and audited foreign-key inserts (#742)", () => {
  it.each(AUDITED_INSERTS)(
    "an erase queued on the chain does not deadlock with a $name",
    async ({ run }) => {
      const ws = await createWorkspace();
      // The erase queues on the chain first; the write then inserts its
      // rows (the organization row FOR KEY SHARE) and reaches its audit
      // event. On release the erase gets the chain and must delete the row
      // the write holds.
      const hold = await holdAuditChains([ws.workspaceId]);
      const erase = settle(eraseWorkspace(eraseInput(ws)));
      await hold.waitFor(1);
      const write = settle(run(ws));
      await untilSettledOrWaiting(write, hold.waiting, 2);
      hold.release();
      await hold.done;

      const [erased, written] = await Promise.all([erase, write]);
      expect(errorCode(erased)).toBeNull();
      expect(erased).toMatchObject({
        ok: true,
        value: { alreadyErased: false },
      });
      // The workspace is gone, so the write cannot commit; it fails at its
      // audit event, not as a deadlock.
      expect(errorCode(written)).not.toBe("40P01");
      expect(errorCode(written)).toBe("audit.workspace_erasing");
      expect(await workspaceExists(ws.workspaceId)).toBe(false);
    },
  );

  it.each(AUDITED_INSERTS)(
    "a $name queued on the chain commits before the erase",
    async ({ run }) => {
      const ws = await createWorkspace();
      // Regression guard: the write queues first, so it is in flight when
      // the erase starts; the erase waits for it, then erases.
      const hold = await holdAuditChains([ws.workspaceId]);
      const write = settle(run(ws));
      await hold.waitFor(1);
      const erase = settle(eraseWorkspace(eraseInput(ws)));
      await hold.waitFor(2);
      hold.release();
      await hold.done;

      const [written, erased] = await Promise.all([write, erase]);
      expect(errorCode(written)).toBeNull();
      expect(errorCode(erased)).toBeNull();
      expect(await workspaceExists(ws.workspaceId)).toBe(false);
      const events = await db
        .select({ action: auditEvent.action })
        .from(auditEvent)
        .where(eq(auditEvent.workspaceId, ws.workspaceId));
      expect(events.map((event) => event.action)).toContain("workspace.erased");
      expect(events).toHaveLength(2);
    },
  );
});

describe("concurrent workspace erases (#742)", () => {
  it("two erases of one workspace: one erases, the other returns cleanly", async () => {
    const ws = await createWorkspace();
    // An audited write in flight holds the erase gate shared, so both
    // erases start before either can take it exclusively.
    const write = await holdAuditedWrite(ws.workspaceId);
    const first = settle(eraseWorkspace(eraseInput(ws)));
    const second = settle(eraseWorkspace(eraseInput(ws)));
    await write.waitFor(2);
    write.release();
    await write.done;

    const results = await Promise.all([first, second]);
    for (const result of results) expect(errorCode(result)).toBeNull();
    const outcomes = results.map((result) =>
      result.ok ? result.value : undefined,
    );
    expect(outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ alreadyErased: false }),
        expect.objectContaining({ alreadyErased: true }),
      ]),
    );
    expect(await workspaceExists(ws.workspaceId)).toBe(false);
    const events = await db
      .select({ action: auditEvent.action })
      .from(auditEvent)
      .where(eq(auditEvent.workspaceId, ws.workspaceId))
      .orderBy(asc(auditEvent.sequenceNumber));
    expect(events.map((event) => event.action)).toEqual([
      "test.write",
      "workspace.erased",
    ]);
  });
});

describe("audit events after a commit (#742)", () => {
  it("are skipped, not thrown, while the workspace is being erased", async () => {
    const ws = await createWorkspace();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let gated!: () => void;
    const atGate = new Promise<void>((resolve) => {
      gated = resolve;
    });
    const erase = db.transaction(async (tx) => {
      await acquireWorkspaceEraseGate(tx, ws.workspaceId);
      gated();
      await held;
    });
    await atGate;
    const input = {
      workspaceId: ws.workspaceId,
      actorType: "system" as const,
      action: "test.after_commit",
      resourceType: "organization",
      resourceId: ws.workspaceId,
    };
    const skipped = await recordCommittedAuditEvent(input).finally(release);
    await erase;
    expect(skipped).toBeNull();
    // Once the erase ends, it records again.
    expect(await recordCommittedAuditEvent(input)).not.toBeNull();
  });
});

interface AuditedWriteHold {
  release: () => void;
  done: Promise<void>;
  waitFor: (count: number) => Promise<void>;
}

/** An audited write that took the workspace's audit lock and waits. */
async function holdAuditedWrite(
  workspaceId: string,
): Promise<AuditedWriteHold> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked!: (pid: number) => void;
  const atLock = new Promise<number>((resolve) => {
    locked = resolve;
  });
  const done = db.transaction(async (tx) => {
    const [self] = await tx.execute<{ pid: number }>(
      sql`select pg_backend_pid() as pid`,
    );
    await acquireWorkspaceAuditLock(tx, workspaceId);
    locked(self?.pid ?? 0);
    await held;
    await recordAuditEvent(
      {
        workspaceId,
        actorType: "system",
        action: "test.write",
        resourceType: "organization",
        resourceId: workspaceId,
      },
      tx,
    );
  });
  const holderPid = await atLock;
  const waitFor = async (count: number) => {
    for (let i = 0; i < 200; i++) {
      const [row] = await db.execute<{ n: number }>(
        sql`with direct as (select pid from pg_stat_activity where ${holderPid}::int = any(pg_blocking_pids(pid)))
          select count(*)::int as n from pg_stat_activity
          where pg_blocking_pids(pid) && (array[${holderPid}::int] || array(select pid from direct))`,
      );
      if ((row?.n ?? 0) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`fewer than ${count} backends wait on the write`);
  };
  return { release, done, waitFor };
}

function eraseInput(ws: Workspace) {
  return {
    workspaceId: ws.workspaceId,
    actor: { userId: ws.actorId },
    via: "platform_admin" as const,
  };
}

/** Until the write settled or `count` backends wait on the hold. */
async function untilSettledOrWaiting(
  write: Promise<Settled>,
  waiting: () => Promise<number>,
  count: number,
): Promise<void> {
  const progress = { isSettled: false };
  void write.finally(() => {
    progress.isSettled = true;
  });
  for (let i = 0; i < 200 && !progress.isSettled; i++) {
    if ((await waiting()) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(progress.isSettled).toBe(true);
}

async function workspaceExists(workspaceId: string): Promise<boolean> {
  const rows = await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, workspaceId));
  return rows.length > 0;
}

async function createWorkspace(): Promise<Workspace> {
  const workspaceId = generateId();
  const actorId = generateId();
  await db.insert(user).values({
    id: actorId,
    name: "I742",
    email: `i742-${actorId}-${RUN_ID}@example.com`,
    emailVerified: true,
  });
  userIds.push(actorId);
  await db.insert(organization).values({
    id: workspaceId,
    name: `I742 ${workspaceId}`,
    slug: `i742-${workspaceId}`.toLowerCase(),
    createdAt: new Date(),
    // A running trial: the connect's trial claim locks the row too.
    trialEndsAt: new Date(Date.now() + 86_400_000),
  });
  orgIds.push(workspaceId);
  return { workspaceId, actorId };
}

type Settled = { ok: true; value: unknown } | { ok: false; error: unknown };

function settle(promise: Promise<unknown>): Promise<Settled> {
  return promise.then(
    (value: unknown) => ({ ok: true, value }) as const,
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
