/**
 * Issue #1237: the retention sweep locks a workspace's chats, and deleting
 * them writes their usage (migration 0116), which needs the organization row.
 * `eraseWorkspace` deletes that row, then its chats: the other order, so
 * Postgres cancelled one of the two (40P01), mostly the erase.
 * Issue #1265: erasing one contact and deleting an agent delete chats too.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  contact,
  conversation,
  lead,
  member,
  message,
  messageAttachment,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  acquireWorkspaceAuditLock,
  acquireWorkspaceEraseGate,
} from "../modules/audit/service";
import { sweepExpiredConversations } from "../modules/privacy/retention";
import { eraseContact, eraseWorkspace } from "../modules/privacy/service";

import type { AuditTx } from "../modules/audit/service";

vi.mock("@workspace/storage/server", async (original) => ({
  ...(await original<object>()),
  listObjects: async () => ({ paths: [] }),
  deleteObject: async () => undefined,
}));

const ROUNDS = 40;
const CHATS = 12;
/** Long ago, so a sweep at this time finds the chats of this file only. */
const THEN = new Date("1990-01-10T08:00:00.000Z");
const NOW = new Date("1991-01-10T08:00:00.000Z");
const orgIds: string[] = [];
const chatIds: string[] = [];
const ORIGIN = "http://localhost:3000";
let ownerId = "";
let cookie = "";

beforeAll(async () => {
  const email = `i1265-${crypto.randomUUID()}@example.com`;
  const password = "TestPassword123!";
  const signUp = await auth.api.signUpEmail({
    body: { email, password, name: "Owner" },
  });
  ownerId = signUp.user.id;
  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, ownerId));
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
}, 60_000);

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, orgIds));
  await db.delete(user).where(eq(user.id, ownerId));
});

const sweep = (workspaceId?: string) =>
  sweepExpiredConversations({
    workspaceId,
    now: NOW,
    deleteObject: async () => undefined,
  });

const erase = (workspaceId: string) =>
  eraseWorkspace({
    workspaceId,
    actor: { userId: "i1237" },
    via: "platform_admin",
  });

describe("workspace erase and the retention sweep (#1237)", () => {
  it("an erase waits for a sweep that already locked the chats", async () => {
    const ws = await createWorkspace();
    let both: Promise<unknown[]> | undefined;
    await db.transaction(async (tx) => {
      // The sweep has its chats and waits to write the contact on this lead.
      const pid = await holdLeads(tx, ws);
      const swept = sweep(ws);
      swept.catch(() => undefined);
      await untilBlocked(pid, 1);
      both = Promise.all([swept, erase(ws)]);
      both.catch(() => undefined);
      await untilBlocked(pid, 2);
    });
    expect(await both).toMatchObject([
      { deleted: CHATS },
      { alreadyErased: false },
    ]);
    expect(await leftovers()).toEqual([]);
  });

  it("a sweep passes over a workspace being erased and does the others", async () => {
    const [erasing, other] = [await createWorkspace(), await createWorkspace()];
    await db.transaction(async (tx) => {
      await acquireWorkspaceEraseGate(tx, erasing);
      const result = await sweep();
      expect(result).toMatchObject({ deleted: CHATS, skipped: CHATS });
      expect(result.held).toHaveLength(CHATS);
    });
    // No row of the workspace being erased was touched, files included.
    const files = await db
      .select({ workspaceId: messageAttachment.workspaceId })
      .from(messageAttachment)
      .where(inArray(messageAttachment.workspaceId, [erasing, other]));
    expect(files).toEqual([{ workspaceId: erasing }]);
    await Promise.all([erase(erasing), erase(other)]);
    expect(await leftovers()).toEqual([]);
  });

  it("a sweep takes the audit chains in the order of a store takeover", async () => {
    // `acquireWorkspaceAuditLocks` puts "Z" before "a"; a locale does not.
    const run = crypto.randomUUID();
    const first = await createWorkspace(`i1237-Z${run}`);
    const second = await createWorkspace(`i1237-a${run}`);
    let swept: ReturnType<typeof sweep> | undefined;
    await db.transaction(async (tx) => {
      const [self] = await tx.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
      );
      await acquireWorkspaceAuditLock(tx, first);
      swept = sweep();
      swept.catch(() => undefined);
      await untilBlocked(self!.pid, 1);
      await acquireWorkspaceAuditLock(tx, second);
    });
    expect(await swept).toMatchObject({ deleted: 2 * CHATS });
    await Promise.all([erase(first), erase(second)]);
    expect(await leftovers()).toEqual([]);
  });

  it(`both at once, ${ROUNDS} rounds, never fail and leave nothing`, async () => {
    const failures: string[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      const ws = await createWorkspace();
      // Moves the start of the erase across the sweep, round by round.
      const results = await Promise.allSettled([
        sweep(ws),
        sleep(round % 20).then(() => erase(ws)),
      ]);
      for (const [i, result] of results.entries()) {
        if (result.status === "rejected") {
          failures.push(`${i ? "erase" : "sweep"}: ${code(result.reason)}`);
        }
      }
    }
    expect(failures).toEqual([]);
    expect(await leftovers()).toEqual([]);
  }, 120_000);
});

interface Subject {
  workspaceId: string;
  agentId: string;
  contactId: string;
}

interface ChatDelete {
  name: string;
  run: (subject: Subject) => Promise<unknown>;
  /** The audit event that commits with its deletes. */
  action: string;
  /** What it may answer once the workspace is gone or going. */
  refusals: string[];
}

const CHAT_DELETES: ChatDelete[] = [
  {
    name: "contact erase",
    run: ({ workspaceId, contactId }) =>
      eraseContact({ workspaceId, contactId, actor: { userId: ownerId } }),
    action: "contact.erased",
    refusals: ["audit.workspace_erasing", "privacy.contact_not_found"],
  },
  {
    name: "agent delete",
    run: async ({ workspaceId, agentId }) => {
      const res = await appRouter.request(
        `${ORIGIN}/api/organizations/${workspaceId}/agents/${agentId}`,
        { method: "DELETE", headers: { cookie, origin: ORIGIN } },
      );
      const body = (await res.json()) as { code?: string };
      if (res.status !== 200) {
        throw Object.assign(new Error(`${res.status}`), { code: body.code });
      }
      return body;
    },
    action: "agent.delete",
    refusals: [
      "audit.workspace_erasing",
      "error.not_found",
      // Its membership went with the workspace.
      "error.forbidden",
    ],
  },
];

describe.each(CHAT_DELETES)(
  "workspace erase and a $name (#1265)",
  ({ name, run, action, refusals }) => {
    it("an erase waits for one that already locked the chats", async () => {
      const subject = await createSubject();
      let both: Promise<unknown[]> | undefined;
      await db.transaction(async (tx) => {
        const pid = await holdLeads(tx, subject.workspaceId);
        const deleted = run(subject);
        deleted.catch(() => undefined);
        await untilBlocked(pid, 1);
        both = Promise.all([deleted, erase(subject.workspaceId)]);
        both.catch(() => undefined);
        await untilBlocked(pid, 2);
      });
      const [, erased] = (await both) ?? [];
      expect(erased).toMatchObject({ alreadyErased: false });
      expect(await audited(subject.workspaceId, action)).toBe(true);
      expect(await leftovers()).toEqual([]);
    });

    it("answers 409 without waiting while the workspace is erased", async () => {
      const subject = await createSubject();
      await db.transaction(async (tx) => {
        await acquireWorkspaceEraseGate(tx, subject.workspaceId);
        await holdLeads(tx, subject.workspaceId);
        await expect(run(subject)).rejects.toMatchObject({
          code: "audit.workspace_erasing",
        });
      });
      // Refused is not done: no row went and no event says so.
      expect(await audited(subject.workspaceId, action)).toBe(false);
      const chats = await db
        .select({ contactId: conversation.contactId })
        .from(conversation)
        .where(eq(conversation.workspaceId, subject.workspaceId));
      expect(chats).toHaveLength(CHATS);
      await erase(subject.workspaceId);
      expect(await leftovers()).toEqual([]);
    });

    it(`both at once, ${ROUNDS} rounds, never deadlock and leave nothing`, async () => {
      const failures: string[] = [];
      for (let round = 0; round < ROUNDS; round++) {
        const subject = await createSubject();
        // Moves the start of the erase across the other, round by round.
        const [deleted, erased] = await Promise.allSettled([
          run(subject),
          sleep(round % 20).then(() => erase(subject.workspaceId)),
        ]);
        if (
          deleted.status === "rejected" &&
          !refusals.includes(code(deleted.reason))
        ) {
          failures.push(`${name}: ${code(deleted.reason)}`);
        }
        if (erased.status === "rejected") {
          failures.push(`erase: ${code(erased.reason)}`);
        }
        const isDone = deleted.status === "fulfilled";
        if (isDone !== (await audited(subject.workspaceId, action))) {
          failures.push(`${name}: done ${isDone}, its audit event disagrees`);
        }
      }
      expect(failures).toEqual([]);
      expect(await leftovers()).toEqual([]);
    }, 120_000);
  },
);

/** A workspace of the signed-in owner, whose one contact has all chats. */
async function createSubject(): Promise<Subject> {
  const workspaceId = await createWorkspace();
  await db.insert(member).values({
    id: crypto.randomUUID(),
    organizationId: workspaceId,
    userId: ownerId,
    role: "owner",
    createdAt: THEN,
  });
  const [chat] = await db
    .select({
      agentId: conversation.agentId,
      contactId: conversation.contactId,
    })
    .from(conversation)
    .where(eq(conversation.workspaceId, workspaceId))
    .limit(1);
  return {
    workspaceId,
    agentId: chat!.agentId,
    contactId: chat!.contactId!,
  };
}

async function audited(workspaceId: string, action: string): Promise<boolean> {
  const events = await db
    .select({ id: auditEvent.id })
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, workspaceId),
        eq(auditEvent.action, action),
      ),
    );
  return events.length > 0;
}

/** Holds the workspace's leads, which a chat delete locks after the chats. */
async function holdLeads(tx: AuditTx, workspaceId: string): Promise<number> {
  const [self] = await tx.execute<{ pid: number }>(
    sql`select pg_backend_pid() as pid`,
  );
  await tx
    .select({ id: lead.id })
    .from(lead)
    .where(eq(lead.workspaceId, workspaceId))
    .for("update");
  return self!.pid;
}

async function createWorkspace(
  id = `i1237-${crypto.randomUUID()}`,
): Promise<string> {
  await db.insert(organization).values({
    id,
    name: id,
    slug: id,
    createdAt: THEN,
    conversationRetentionDays: 90,
  });
  orgIds.push(id);
  const [bot] = await db
    .insert(agent)
    .values({ workspaceId: id, name: "Bot", slug: id })
    .returning({ id: agent.id });
  const [person] = await db
    .insert(contact)
    .values({ workspaceId: id, name: "Sara" })
    .returning({ id: contact.id });
  const chats = await db
    .insert(conversation)
    .values(
      Array.from({ length: CHATS }, () => ({
        workspaceId: id,
        agentId: bot!.id,
        contactId: person!.id,
        visitorId: crypto.randomUUID(),
        channel: "widget" as const,
        lastMessageAt: THEN,
      })),
    )
    .returning({ id: conversation.id });
  chatIds.push(...chats.map((chat) => chat.id));
  const messages = await db
    .insert(message)
    .values(
      chats.map((chat) => ({
        conversationId: chat.id,
        senderType: "agent" as const,
        content: "answer",
        metadata: { creditMultiplier: 1 },
        createdAt: THEN,
      })),
    )
    .returning({ id: message.id });
  await db.insert(messageAttachment).values({
    workspaceId: id,
    conversationId: chats[0]!.id,
    messageId: messages[0]!.id,
    agentId: bot!.id,
    filename: "photo.png",
    sha256: "0".repeat(64),
    mimeType: "image/png",
    sizeBytes: 1,
    storagePath: `chat-attachments/${id}/photo.png`,
    createdAt: THEN,
  });
  await db.insert(lead).values({
    workspaceId: id,
    agentId: bot!.id,
    conversationId: chats[0]!.id,
    visitorId: "sara",
    name: "Sara",
  });
  return id;
}

/** Tables that still hold a row of an erased workspace; its audit stays. */
async function leftovers(): Promise<string[]> {
  const columns = await db.execute<{ table: string; column: string }>(
    sql`select c.table_name as "table", c.column_name as "column"
      from information_schema.columns c
      join information_schema.tables t using (table_schema, table_name)
      where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
        and c.column_name in ('workspace_id', 'organization_id')`,
  );
  const checks = [
    ...[...columns]
      .filter(({ table }) => table !== "audit_event")
      .map(({ table, column }) => ({ table, column, values: orgIds })),
    { table: "organization", column: "id", values: orgIds },
    { table: "message", column: "conversation_id", values: chatIds },
  ];
  expect(checks.length).toBeGreaterThan(20);
  const left: string[] = [];
  for (const { table, column, values } of checks) {
    const rows = await db.execute(
      sql`select 1 from ${sql.identifier(table)} where ${sql.identifier(column)}::text in (${list(values)}) limit 1`,
    );
    if (rows.length > 0) left.push(table);
  }
  const erased = await db
    .select({ workspaceId: auditEvent.workspaceId })
    .from(auditEvent)
    .where(
      sql`${inArray(auditEvent.workspaceId, orgIds)} and ${eq(auditEvent.action, "workspace.erased")}`,
    );
  expect(erased).toHaveLength(orgIds.length);
  return left;
}

const list = (values: string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );

/** Until this many connections wait for this one, directly or in a chain. */
async function untilBlocked(pid: number, waiting: number) {
  await vi.waitFor(
    async () => {
      const [row] = await db.execute<{ n: number }>(
        sql`with recursive waits(pid) as (
            select ${pid}::int
            union
            select a.pid from pg_stat_activity a
            join waits on waits.pid = any(pg_blocking_pids(a.pid))
          ) select count(*)::int - 1 as n from waits`,
      );
      expect(row?.n).toBeGreaterThanOrEqual(waiting);
    },
    { timeout: 5_000, interval: 20 },
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The Postgres error code (40P01 for a deadlock), or the message. */
function code(error: unknown): string {
  let cause = error;
  while (cause instanceof Error) {
    if ("code" in cause && typeof cause.code === "string") return cause.code;
    if (!cause.cause) return cause.message;
    cause = cause.cause;
  }
  return String(cause);
}
