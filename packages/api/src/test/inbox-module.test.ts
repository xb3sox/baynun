/**
 * Issue #55: inbox module. Real HTTP calls through `appRouter` with Better
 * Auth sessions, so membership, the verified-user gate and tenant scoping are
 * exercised exactly as in production.
 */
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  chatwootMapping,
  contact,
  conversation,
  conversationLabel,
  cannedResponse,
  label,
  message,
  notification,
  notificationRead,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { recordAuditEvent } from "../modules/audit/service";
import {
  getEnrichedConversationMessages,
  loadStoredChatHistory,
} from "../modules/chat/service";
import { recordVisitorMessage } from "../modules/escalation/handoff";
import { createEscalationRouter } from "../modules/escalation/webhook";
import { assignConversation } from "../modules/inbox/service";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string, verified = true): Promise<Actor> {
  const email = `inbox-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  userIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, signUp.user.id));
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!verified) {
    await db
      .update(user)
      .set({ emailVerified: false })
      .where(eq(user.id, signUp.user.id));
  }
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
  return { id: signUp.user.id, cookie };
}

function call(
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return Promise.resolve(
    appRouter.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie: actor.cookie,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    }),
  );
}

async function json<T = Record<string, unknown>>(
  res: Response | Promise<Response>,
  status: number,
): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect({ status: r.status, text }).toMatchObject({ status });
  return JSON.parse(text) as T;
}

async function createOrg(owner: Actor, slug: string): Promise<string> {
  const res = await call(owner, "POST", "/api/auth/organization/create", {
    name: slug,
    slug,
  });
  const { id } = await json<{ id: string }>(res, 200);
  orgIds.push(id);
  return id;
}

const inbox = (orgId: string) => `/api/organizations/${orgId}/inbox`;

interface Summary {
  id: string;
  status: string;
  handlingMode: string;
  pinned: boolean;
  priority: string;
  unreadCount: number;
  assignee: { id: string } | null;
  contact: { name: string | null } | null;
  lastMessage: { content: string; senderType: string } | null;
  labels: { id: string; name: string }[];
}

let ownerA: Actor;
let staffA: Actor;
let unverifiedA: Actor;
let outsider: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentB: string;

async function seedConversation(
  workspaceId: string,
  values: Partial<typeof conversation.$inferInsert> & {
    contactName?: string;
    contactEmail?: string;
    lastText?: string;
  } = {},
) {
  const { contactName, contactEmail, lastText, ...rest } = values;
  let contactId: string | undefined;
  if (contactName || contactEmail) {
    const [c] = await db
      .insert(contact)
      .values({ workspaceId, name: contactName, email: contactEmail })
      .returning();
    contactId = c!.id;
  }
  const status = rest.status ?? "active";
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId,
      agentId: workspaceId === orgA ? agentA : agentB,
      visitorId: `vis-${crypto.randomUUID().slice(0, 8)}`,
      channel: "widget",
      handlingMode: status === "active" || status === "closed" ? "ai" : "human",
      contactId,
      ...rest,
    })
    .returning();
  if (lastText) {
    await db.insert(message).values({
      conversationId: row!.id,
      senderType: "visitor",
      content: lastText,
    });
  }
  return row!;
}

const at = (minute: number) => new Date(Date.UTC(2030, 0, 1, 0, minute));

async function auditActions(workspaceId: string, resourceId: string) {
  const rows = await db
    .select({ action: auditEvent.action })
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, workspaceId),
        eq(auditEvent.resourceId, resourceId),
      ),
    );
  return rows.map((r) => r.action);
}

describe("Issue #55: inbox module", () => {
  beforeAll(async () => {
    [ownerA, staffA, unverifiedA, outsider, ownerB] = await Promise.all([
      signIn("owner-a"),
      signIn("staff-a"),
      signIn("unverified-a", false),
      signIn("outsider"),
      signIn("owner-b"),
    ]);
    orgA = await createOrg(ownerA, `inbox-a-${RUN_ID}`);
    orgB = await createOrg(ownerB, `inbox-b-${RUN_ID}`);
    for (const m of [staffA, unverifiedA]) {
      await auth.api.addMember({
        body: { userId: m.id, organizationId: orgA, role: "member" },
      });
    }
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "inbox-a" },
        { workspaceId: orgB, name: "B", slug: "inbox-b" },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentB = agents[1]!.id;
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("isolates tenants on every route family", async () => {
    const conv = await seedConversation(orgA);
    const [labelA] = await db
      .insert(label)
      .values({ workspaceId: orgA, name: `iso-${RUN_ID}` })
      .returning();
    const [cannedA] = await db
      .insert(cannedResponse)
      .values({ workspaceId: orgA, title: "Greeting", body: "Hello!" })
      .returning();
    const [notificationA] = await db
      .insert(notification)
      .values({ workspaceId: orgA, type: "escalation", title: "Handoff" })
      .returning();
    const c = `/conversations/${conv.id}`;
    const routes: [string, string, unknown?][] = [
      ["GET", "/conversations"],
      ["GET", "/counts"],
      ["GET", c],
      ["GET", `${c}/export`],
      ["GET", `${c}/export?format=csv&notes=true`],
      ["PATCH", c, { pinned: true }],
      ["GET", `${c}/messages`],
      ["POST", `${c}/messages`, { content: "hi" }],
      ["POST", `${c}/notes`, { content: "note" }],
      ["POST", `${c}/read`, { throughMessageId: "m" }],
      ["POST", `${c}/takeover`],
      ["POST", `${c}/resume-ai`],
      ["POST", `${c}/resolve`],
      ["POST", `${c}/reopen`],
      ["POST", `${c}/assign`, { userId: null }],
      ["POST", `${c}/labels`, { labelId: labelA!.id }],
      ["DELETE", `${c}/labels/${labelA!.id}`],
      ["GET", "/labels"],
      ["POST", "/labels", { name: "x" }],
      ["PATCH", `/labels/${labelA!.id}`, { name: "y" }],
      ["DELETE", `/labels/${labelA!.id}`],
      ["GET", "/canned-responses"],
      ["POST", "/canned-responses", { title: "t", body: "b" }],
      ["PATCH", `/canned-responses/${cannedA!.id}`, { body: "x" }],
      ["DELETE", `/canned-responses/${cannedA!.id}`],
      ["GET", "/notifications"],
      ["POST", "/notifications/read"],
      ["POST", `/notifications/${notificationA!.id}/read`],
    ];

    for (const [method, path, body] of routes) {
      // Not a member of org A: forbidden before any lookup.
      for (const actor of [ownerB, outsider]) {
        const res = await call(actor, method, `${inbox(orgA)}${path}`, body);
        expect({ method, path, status: res.status }).toEqual({
          method,
          path,
          status: 403,
        });
      }
      // Member of org B addressing org A ids through org B: not found.
      const collection = [
        "/conversations",
        "/counts",
        "/labels",
        "/canned-responses",
        "/notifications",
        "/notifications/read",
      ];
      if (collection.includes(path)) continue;
      const res = await call(ownerB, method, `${inbox(orgB)}${path}`, body);
      expect({ method, path, status: res.status }).toEqual({
        method,
        path,
        status: 404,
      });
    }

    const list = await json<{ conversations: Summary[] }>(
      call(ownerB, "GET", `${inbox(orgB)}/conversations`),
      200,
    );
    expect(list.conversations.map((r) => r.id)).not.toContain(conv.id);
    const [after] = await db
      .select()
      .from(conversation)
      .where(eq(conversation.id, conv.id));
    expect(after).toMatchObject({ status: "active", pinned: false });
    expect(await auditActions(orgB, conv.id)).toEqual([]);
    // Org B's "mark all read" never touches org A's notifications.
    await json(call(ownerB, "POST", `${inbox(orgB)}/notifications/read`), 200);
    const [stillUnread] = await db
      .select()
      .from(notification)
      .where(eq(notification.id, notificationA!.id));
    expect(stillUnread?.readAt).toBeNull();
    const foreignReads = await db
      .select()
      .from(notificationRead)
      .where(eq(notificationRead.notificationId, notificationA!.id));
    expect(foreignReads).toEqual([]);
  }, 60_000);

  it("blocks unverified members on writes but keeps their reads", async () => {
    const conv = await seedConversation(orgA, { status: "waiting" });
    const c = `${inbox(orgA)}/conversations/${conv.id}`;
    await json(call(unverifiedA, "GET", `${inbox(orgA)}/conversations`), 200);
    await json(call(unverifiedA, "GET", c), 200);
    for (const [method, path, body] of [
      ["POST", `${c}/takeover`],
      ["POST", `${c}/messages`, { content: "hi" }],
      ["POST", `${c}/notes`, { content: "n" }],
      ["POST", `${c}/assign`, { userId: unverifiedA.id }],
      ["POST", `${c}/read`, { throughMessageId: "m" }],
      ["PATCH", c, { priority: "high" }],
    ] as const) {
      const res = await call(unverifiedA, method, path, body);
      expect({ path, status: res.status }).toEqual({ path, status: 403 });
    }
    // Members cannot manage workspace labels; admins and owners can.
    const res = await call(staffA, "POST", `${inbox(orgA)}/labels`, {
      name: `member-${RUN_ID}`,
    });
    expect(res.status).toBe(403);
    const [row] = await db
      .select()
      .from(conversation)
      .where(eq(conversation.id, conv.id));
    expect(row).toMatchObject({ status: "waiting", assignedUserId: null });
  }, 30_000);

  it("finds a chat by any of its messages, in its own workspace only", async () => {
    const word = `decaf-${RUN_ID}`;
    const hit = await seedConversation(orgA);
    const later = new Date(Date.now() + 1000);
    await db.insert(message).values([
      {
        conversationId: hit.id,
        senderType: "visitor",
        content: `Is the ${word} blend back?`,
      },
      {
        conversationId: hit.id,
        senderType: "agent",
        content: "Yes, since Monday.",
        createdAt: later,
      },
    ]);
    // A state event is no message, and another workspace has its own.
    const event = await seedConversation(orgA);
    await db.insert(message).values({
      conversationId: event.id,
      senderType: "system",
      content: word,
    });
    const foreign = await seedConversation(orgB, { lastText: word });
    await db.insert(message).values({
      conversationId: foreign.id,
      senderType: "agent",
      content: "Yes.",
      createdAt: later,
    });
    const search = async (actor: Actor, org: string) =>
      (
        await json<{ conversations: Summary[] }>(
          call(actor, "GET", `${inbox(org)}/conversations?q=${word}`),
          200,
        )
      ).conversations.map((row) => row.id);
    expect(await search(ownerA, orgA)).toEqual([hit.id]);
    expect(await search(ownerB, orgB)).toEqual([foreign.id]);
    await db.delete(conversation).where(eq(conversation.id, foreign.id));
  }, 30_000);

  it("filters, sorts waiting then pinned first and paginates without gaps or overlap", async () => {
    const [vip] = await db
      .insert(label)
      .values({ workspaceId: orgB, name: "vip" })
      .returning();
    const tie = new Date("2026-01-01T10:00:00.000Z");
    const seeded = [
      await seedConversation(orgB, {
        lastMessageAt: new Date("2026-01-01T09:00:00Z"),
        pinned: true,
        contactName: "Pinned Person",
      }),
      await seedConversation(orgB, {
        id: `tie-${RUN_ID}-a`,
        lastMessageAt: tie,
        status: "waiting",
        unreadCount: 3,
        contactEmail: "needle@example.com",
      }),
      await seedConversation(orgB, {
        id: `tie-${RUN_ID}-b`,
        lastMessageAt: tie,
        status: "human_handling",
        assignedUserId: ownerB.id,
        lastText: "my order is late",
      }),
      await seedConversation(orgB, {
        id: `tie-${RUN_ID}-c`,
        lastMessageAt: tie,
        channel: "whatsapp",
      }),
      await seedConversation(orgB, {
        lastMessageAt: new Date("2026-01-01T08:00:00Z"),
        status: "closed",
      }),
    ];
    const playground = await seedConversation(orgB, {
      channel: "playground",
    });
    const [pinned, waiting, mine, whatsapp, closed] = seeded;
    await db.insert(conversationLabel).values({
      conversationId: whatsapp!.id,
      labelId: vip!.id,
      workspaceId: orgB,
    });

    const list = async (query: string) =>
      (
        await json<{ conversations: Summary[]; nextCursor: string | null }>(
          call(ownerB, "GET", `${inbox(orgB)}/conversations?${query}`),
          200,
        )
      ).conversations.map((r) => r.id);

    const all = await list("limit=100");
    expect(all).not.toContain(playground.id);
    // A waiting customer comes before a pinned conversation (#1058).
    expect(all[0]).toBe(waiting!.id);
    // Equal last_message_at: the id tiebreak (desc) decides.
    const tied = [whatsapp, mine].map((r) => r!.id);
    expect(all).toEqual([waiting!.id, pinned!.id, ...tied, closed!.id]);
    expect(await list("channel=playground")).toEqual([playground.id]);

    expect(await list("status=waiting")).toEqual([waiting!.id]);
    // `open` is everything that is not closed.
    expect(await list("status=open")).toEqual(
      all.filter((id) => id !== closed!.id),
    );
    expect(await list("status=closed")).toEqual([closed!.id]);
    expect(await list("handlingMode=human")).toEqual([waiting!.id, mine!.id]);
    expect(await list("assignee=me")).toEqual([mine!.id]);
    expect(await list(`assignee=${ownerB.id}`)).toEqual([mine!.id]);
    expect(await list("assignee=unassigned")).not.toContain(mine!.id);
    expect(await list(`labelId=${vip!.id}`)).toEqual([whatsapp!.id]);
    expect(await list("channel=whatsapp")).toEqual([whatsapp!.id]);
    expect(await list(`agentId=${agentB}`)).toHaveLength(all.length);
    expect(await list(`agentId=${agentA}`)).toEqual([]);
    expect(await list("unread=true")).toEqual([waiting!.id]);
    expect(await list("q=needle")).toEqual([waiting!.id]);
    expect(await list("q=pinned%20person")).toEqual([pinned!.id]);
    expect(await list("q=order%20is%20late")).toEqual([mine!.id]);
    expect(await list("q=%25")).toEqual([]);

    const detail = await json<{ conversation: Summary }>(
      call(ownerB, "GET", `${inbox(orgB)}/conversations/${whatsapp!.id}`),
      200,
    );
    expect(detail.conversation.labels.map((l) => l.name)).toEqual(["vip"]);
    const mineRow = (
      await json<{ conversations: Summary[] }>(
        call(ownerB, "GET", `${inbox(orgB)}/conversations?assignee=me`),
        200,
      )
    ).conversations[0];
    expect(mineRow?.lastMessage).toEqual({
      content: "my order is late",
      senderType: "visitor",
    });
    expect(mineRow?.assignee?.id).toBe(ownerB.id);

    // Walk every page of two; the union must equal the full list, in order.
    const walked: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { conversations: Summary[]; nextCursor: string | null } =
        await json(
          call(
            ownerB,
            "GET",
            `${inbox(orgB)}/conversations?limit=2${cursor ? `&cursor=${cursor}` : ""}`,
          ),
          200,
        );
      walked.push(...page.conversations.map((r) => r.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(walked).toEqual(all);

    await json(
      call(ownerB, "GET", `${inbox(orgB)}/conversations?cursor=garbage`),
      422,
    );
    // Well-formed but impossible date: still a 422, never a cast error.
    const badDate = Buffer.from(
      JSON.stringify({ pinned: false, at: "2026-02-30 10:00:00", id: "x" }),
    ).toString("base64url");
    const yearZero = Buffer.from(
      JSON.stringify({ pinned: false, at: "0000-01-01 10:00:00", id: "x" }),
    ).toString("base64url");
    for (const bad of [badDate, yearZero]) {
      await json(
        call(ownerB, "GET", `${inbox(orgB)}/conversations?cursor=${bad}`),
        422,
      );
    }
  }, 60_000);

  it("runs takeover, reply, assign, resume and resolve through the state machine", async () => {
    const base = (id: string) => `${inbox(orgA)}/conversations/${id}`;
    const conv = await seedConversation(orgA, { unreadCount: 2 });

    // AI-handled and not taken over: replying is a conflict, nothing stored.
    await json(
      call(staffA, "POST", `${base(conv.id)}/messages`, { content: "hi" }),
      409,
    );
    expect(
      await db
        .select()
        .from(message)
        .where(eq(message.conversationId, conv.id)),
    ).toHaveLength(0);

    const taken = await json<{ conversation: Summary }>(
      call(staffA, "POST", `${base(conv.id)}/takeover`),
      200,
    );
    expect(taken.conversation).toMatchObject({
      status: "human_handling",
      handlingMode: "human",
      assignee: { id: staffA.id },
    });
    await json(call(ownerA, "POST", `${base(conv.id)}/takeover`), 409);

    const reply = await json<{
      message: {
        senderType: string;
        senderRef: string;
        deliveryStatus: string;
      };
    }>(
      call(staffA, "POST", `${base(conv.id)}/messages`, {
        content: "Hello, I can help.",
      }),
      201,
    );
    expect(reply.message).toMatchObject({
      senderType: "human",
      senderRef: staffA.id,
      deliveryStatus: "sent",
    });
    // The widget read serves the stored staff reply to the visitor.
    const visitorView = await getEnrichedConversationMessages({
      conversationId: conv.id,
      workspaceId: orgA,
    });
    expect(visitorView.map((m) => m.content)).toContain("Hello, I can help.");

    // Assignment: verified members only.
    await json(
      call(staffA, "POST", `${base(conv.id)}/assign`, { userId: outsider.id }),
      422,
    );
    await json(
      call(staffA, "POST", `${base(conv.id)}/assign`, {
        userId: unverifiedA.id,
      }),
      422,
    );
    await json(
      call(staffA, "POST", `${base(conv.id)}/assign`, { userId: ownerB.id }),
      422,
    );
    const assigned = await json<{ conversation: Summary }>(
      call(staffA, "POST", `${base(conv.id)}/assign`, { userId: ownerA.id }),
      200,
    );
    expect(assigned.conversation.assignee?.id).toBe(ownerA.id);

    const flagged = await json<{ conversation: Summary }>(
      call(staffA, "PATCH", base(conv.id), {
        pinned: true,
        priority: "urgent",
      }),
      200,
    );
    expect(flagged.conversation).toMatchObject({
      pinned: true,
      priority: "urgent",
    });

    const [latest] = await db
      .select({ id: message.id })
      .from(message)
      .where(eq(message.conversationId, conv.id))
      .orderBy(sql`${message.createdAt} desc, ${message.id} desc`)
      .limit(1);
    await json(
      call(staffA, "POST", `${base(conv.id)}/read`, {
        throughMessageId: latest!.id,
      }),
      200,
    );
    const read = await json<{ conversation: Summary }>(
      call(staffA, "GET", base(conv.id)),
      200,
    );
    expect(read.conversation.unreadCount).toBe(0);

    const resumed = await json<{ conversation: Summary }>(
      call(staffA, "POST", `${base(conv.id)}/resume-ai`),
      200,
    );
    expect(resumed.conversation).toMatchObject({
      status: "active",
      handlingMode: "ai",
    });
    // The next visitor message is answered by the AI again.
    const next = await recordVisitorMessage({
      workspaceId: orgA,
      conversationId: conv.id,
      content: "one more question",
    });
    expect(next.aiAnswers).toBe(true);

    await json(
      call(staffA, "POST", `${base(conv.id)}/messages`, { content: "late" }),
      409,
    );
    const resolved = await json<{ conversation: Summary }>(
      call(staffA, "POST", `${base(conv.id)}/resolve`),
      200,
    );
    expect(resolved.conversation.status).toBe("closed");
    await json(call(staffA, "POST", `${base(conv.id)}/resolve`), 409);
    const reopened = await json<{ conversation: Summary }>(
      call(staffA, "POST", `${base(conv.id)}/reopen`),
      200,
    );
    expect(reopened.conversation.status).toBe("active");

    expect(await auditActions(orgA, conv.id)).toEqual(
      expect.arrayContaining([
        "conversation.takeover",
        "conversation.reply",
        "conversation.assign",
        "conversation.update",
        "conversation.resume_ai",
        "conversation.close",
        "conversation.reopen",
        "conversation.read",
      ]),
    );
  }, 60_000);

  it("does not deadlock with a webhook that holds the audit lock and inserts a message", async () => {
    const conv = await seedConversation(orgA, { status: "escalated" });
    const lockKey = `audit_chain:${orgA}`;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: (pid: number) => void;
    const hasAuditLock = new Promise<number>((resolve) => {
      locked = resolve;
    });
    // Same order as the Chatwoot webhook: audit lock, then message insert.
    const webhook = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
      );
      const [self] = await tx.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
      );
      locked(self!.pid);
      await gate;
      await tx.insert(message).values({
        conversationId: conv.id,
        senderType: "human",
        content: "from chatwoot",
      });
    });
    const webhookPid = await hasAuditLock;
    const assign = assignConversation(
      { workspaceId: orgA, userId: staffA.id },
      conv.id,
      ownerA.id,
    );
    // Wait until the assignment (holding the row lock) is blocked by the
    // webhook transaction; only then let the webhook insert its message.
    let blocked = false;
    let settled: PromiseSettledResult<unknown>[] = [];
    try {
      for (let i = 0; i < 250 && !blocked; i++) {
        const [row] = await db.execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_stat_activity
              where ${webhookPid}::int = any(pg_blocking_pids(pid))`,
        );
        blocked = (row?.waiting ?? 0) > 0;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      // Never leave the audit lock held for later tests.
      release();
      // Both transactions finish before any polling error propagates.
      settled = await Promise.allSettled([webhook, assign]);
    }
    expect(blocked).toBe(true);
    expect(settled.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    const [row] = await db
      .select()
      .from(conversation)
      .where(eq(conversation.id, conv.id));
    expect(row?.assignedUserId).toBe(ownerA.id);
  }, 30_000);

  it("leaves Chatwoot-owned conversations to the external provider", async () => {
    const conv = await seedConversation(orgA, { status: "escalated" });
    const base = `${inbox(orgA)}/conversations/${conv.id}`;
    for (const action of ["resume-ai", "resolve", "takeover"]) {
      await json(call(staffA, "POST", `${base}/${action}`), 409);
    }
    await json(call(staffA, "POST", `${base}/messages`, { content: "x" }), 409);
    const [row] = await db
      .select()
      .from(conversation)
      .where(eq(conversation.id, conv.id));
    expect(row?.status).toBe("escalated");
  }, 30_000);

  it("auto-takes over a waiting conversation on reply; external channels stay pending", async () => {
    const waiting = await seedConversation(orgA, {
      status: "waiting",
      channel: "whatsapp",
    });
    const reply = await json<{ message: { deliveryStatus: string } }>(
      call(
        staffA,
        "POST",
        `${inbox(orgA)}/conversations/${waiting.id}/messages`,
        { content: "On it" },
      ),
      201,
    );
    expect(reply.message.deliveryStatus).toBe("pending");
    const [row] = await db
      .select()
      .from(conversation)
      .where(eq(conversation.id, waiting.id));
    expect(row).toMatchObject({
      status: "human_handling",
      handlingMode: "human",
      assignedUserId: staffA.id,
    });
    expect(await auditActions(orgA, waiting.id)).toEqual(
      expect.arrayContaining(["conversation.takeover", "conversation.reply"]),
    );
  }, 30_000);

  it.each(["messages", "notes"] as const)(
    "stores one %s draft across retries, even when requests overlap (#1283)",
    async (route) => {
      const conv = await seedConversation(orgA, { status: "human_handling" });
      const path = `/conversations/${conv.id}/${route}`;
      const draft = { content: "مرحبا", draftId: crypto.randomUUID() };
      const send = (body = draft, actor = staffA) =>
        json<{ message: { id: string; senderRef: string } }>(
          call(actor, "POST", inbox(orgA) + path, body),
          201,
        );

      const [first, concurrent] = await Promise.all([send(), send()]);
      expect(concurrent.message.id).toBe(first.message.id);
      // The response was lost. Another try returns the stored message.
      expect((await send()).message).toEqual(first.message);
      const rows = await db
        .select()
        .from(message)
        .where(eq(message.conversationId, conv.id));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: first.message.id,
        senderType: route === "messages" ? "human" : "note",
      });
      expect(await auditActions(orgA, conv.id)).toEqual([
        route === "messages" ? "conversation.reply" : "conversation.note",
      ]);

      const again = await send({ ...draft, draftId: crypto.randomUUID() });
      expect(again.message.id).not.toBe(first.message.id);
      const other = await send(draft, ownerA);
      expect(other.message.senderRef).toBe(ownerA.id);
      expect(other.message.id).not.toBe(first.message.id);
      await json(call(ownerB, "POST", inbox(orgB) + path, draft), 404);
      await json(call(ownerB, "POST", inbox(orgA) + path, draft), 403);
    },
    30_000,
  );

  it("refuses a changed payload under a used draft id (#1283)", async () => {
    const conv = await seedConversation(orgA, { status: "human_handling" });
    const base = `${inbox(orgA)}/conversations/${conv.id}`;
    const draftId = crypto.randomUUID();
    for (const route of ["messages", "notes"]) {
      const send = (content: string) =>
        call(staffA, "POST", `${base}/${route}`, { content, draftId });
      await json(send("Hello"), 201);
      expect((await send("Changed")).status).toBe(409);
    }
  }, 30_000);

  it("keeps notes out of the visitor read and model history; pages staff messages", async () => {
    const conv = await seedConversation(orgA, { status: "human_handling" });
    for (let i = 0; i < 5; i++) {
      await db.insert(message).values({
        conversationId: conv.id,
        senderType: i % 2 ? "agent" : "visitor",
        content: `turn ${i}`,
      });
    }
    await json(
      call(staffA, "POST", `${inbox(orgA)}/conversations/${conv.id}/notes`, {
        content: "secret internal note",
      }),
      201,
    );

    const visitor = await getEnrichedConversationMessages({
      conversationId: conv.id,
      workspaceId: orgA,
    });
    expect(visitor.map((m) => m.content)).not.toContain("secret internal note");
    const history = await loadStoredChatHistory(conv.id);
    expect(history.map((m) => m.content)).not.toContain("secret internal note");

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: {
        messages: { content: string; senderType: string }[];
        nextCursor: string | null;
      } = await json(
        call(
          staffA,
          "GET",
          `${inbox(orgA)}/conversations/${conv.id}/messages?limit=2${cursor ? `&cursor=${cursor}` : ""}`,
        ),
        200,
      );
      seen.unshift(...page.messages.map((m) => m.content));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual([
      "turn 0",
      "turn 1",
      "turn 2",
      "turn 3",
      "turn 4",
      "secret internal note",
    ]);
  }, 30_000);

  it("keeps label names unique per workspace and labels within the tenant", async () => {
    const name = `Billing ${RUN_ID}`;
    const created = await json<{ label: { id: string } }>(
      call(ownerA, "POST", `${inbox(orgA)}/labels`, { name, color: "warning" }),
      201,
    );
    await json(call(ownerA, "POST", `${inbox(orgA)}/labels`, { name }), 409);
    await json(call(ownerB, "POST", `${inbox(orgB)}/labels`, { name }), 201);
    const other = await json<{ label: { id: string } }>(
      call(ownerA, "POST", `${inbox(orgA)}/labels`, { name: `${name} 2` }),
      201,
    );
    await json(
      call(ownerA, "PATCH", `${inbox(orgA)}/labels/${other.label.id}`, {
        name,
      }),
      409,
    );

    const conv = await seedConversation(orgA);
    const path = `${inbox(orgA)}/conversations/${conv.id}/labels`;
    const added = await json<{ conversation: Summary }>(
      call(staffA, "POST", path, { labelId: created.label.id }),
      200,
    );
    expect(added.conversation.labels.map((l) => l.id)).toEqual([
      created.label.id,
    ]);
    // A label of another workspace cannot be attached.
    const [labelB] = await db
      .select()
      .from(label)
      .where(and(eq(label.workspaceId, orgB), eq(label.name, name)));
    await json(call(staffA, "POST", path, { labelId: labelB!.id }), 404);
    await json(call(staffA, "DELETE", `${path}/${labelB!.id}`), 404);

    const removed = await json<{ conversation: Summary }>(
      call(staffA, "DELETE", `${path}/${created.label.id}`),
      200,
    );
    expect(removed.conversation.labels).toEqual([]);
    await json(
      call(ownerA, "DELETE", `${inbox(orgA)}/labels/${created.label.id}`),
      200,
    );
    await json(
      call(ownerA, "DELETE", `${inbox(orgA)}/labels/${created.label.id}`),
      404,
    );
  }, 30_000);

  it("keeps canned response titles unique per workspace", async () => {
    const path = `${inbox(orgA)}/canned-responses`;
    const title = `Refund ${RUN_ID}`;
    const created = await json<{ cannedResponse: { id: string } }>(
      call(ownerA, "POST", path, { title, body: "We refunded you." }),
      201,
    );
    await json(call(ownerA, "POST", path, { title, body: "dup" }), 409);
    await json(
      call(ownerB, "POST", `${inbox(orgB)}/canned-responses`, {
        title,
        body: "other tenant",
      }),
      201,
    );
    await json(
      call(staffA, "POST", path, { title: `${title} m`, body: "b" }),
      403,
    );
    // A foreign id is 404 even when the title clashes in the caller's tenant.
    await json(
      call(
        ownerB,
        "PATCH",
        `${inbox(orgB)}/canned-responses/${created.cannedResponse.id}`,
        { title },
      ),
      404,
    );
    const second = await json<{ cannedResponse: { id: string } }>(
      call(ownerA, "POST", path, { title: `${title} 2`, body: "b" }),
      201,
    );
    await json(
      call(ownerA, "PATCH", `${path}/${second.cannedResponse.id}`, { title }),
      409,
    );
    const updated = await json<{ cannedResponse: { body: string } }>(
      call(ownerA, "PATCH", `${path}/${created.cannedResponse.id}`, {
        title,
        body: "Updated body",
      }),
      200,
    );
    expect(updated.cannedResponse.body).toBe("Updated body");
    const list = await json<{ cannedResponses: { title: string }[] }>(
      call(staffA, "GET", path),
      200,
    );
    expect(list.cannedResponses.map((r) => r.title)).toEqual(
      expect.arrayContaining([title, `${title} 2`]),
    );
    await json(
      call(ownerA, "DELETE", `${path}/${created.cannedResponse.id}`),
      200,
    );
    expect(await auditActions(orgA, created.cannedResponse.id)).toEqual(
      expect.arrayContaining([
        "canned_response.create",
        "canned_response.update",
        "canned_response.delete",
      ]),
    );
  }, 30_000);

  it("lists notifications and marks them read", async () => {
    const rows = await db
      .insert(notification)
      .values([
        { workspaceId: orgB, type: "lead", title: "New lead" },
        { workspaceId: orgB, type: "escalation", title: "Handoff" },
      ])
      .returning();
    const path = `${inbox(orgB)}/notifications`;
    const unread = await json<{ notifications: { id: string }[] }>(
      call(ownerB, "GET", `${path}?unread=true`),
      200,
    );
    expect(unread.notifications.map((n) => n.id)).toEqual(
      expect.arrayContaining(rows.map((r) => r.id)),
    );
    expect(
      await json(call(ownerB, "POST", `${path}/${rows[0]!.id}/read`), 200),
    ).toEqual({ updated: 1 });
    await json(call(ownerB, "POST", `${path}/missing-id/read`), 404);
    await json(call(ownerB, "POST", `${path}/read`), 200);
    const after = await json<{ notifications: unknown[] }>(
      call(ownerB, "GET", `${path}?unread=true`),
      200,
    );
    expect(after.notifications).toEqual([]);
    const audits = await db
      .select({ action: auditEvent.action })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgB),
          eq(auditEvent.action, "notification.read"),
        ),
      );
    expect(audits.length).toBeGreaterThanOrEqual(2);
  }, 30_000);

  it("marks read exactly through a message and rejects foreign message ids", async () => {
    const base = `${inbox(orgA)}/conversations`;
    const conv = await seedConversation(orgA, { unreadCount: 3 });
    const other = await seedConversation(orgA, { lastText: "elsewhere" });
    const [foreign] = await db
      .select({ id: message.id })
      .from(message)
      .where(eq(message.conversationId, other.id));
    const ids: string[] = [];
    for (const [i, senderType] of (
      ["visitor", "agent", "visitor", "visitor"] as const
    ).entries()) {
      const [m] = await db
        .insert(message)
        .values({
          conversationId: conv.id,
          senderType,
          content: `m${i}`,
          createdAt: at(i),
        })
        .returning({ id: message.id });
      ids.push(m!.id);
    }
    const unread = async () =>
      (
        await json<{ conversation: Summary }>(
          call(staffA, "GET", `${base}/${conv.id}`),
          200,
        )
      ).conversation.unreadCount;
    const read = (through: string) =>
      call(staffA, "POST", `${base}/${conv.id}/read`, {
        throughMessageId: through,
      });

    // Read through the first visitor message: two visitor messages came after.
    await json(read(ids[0]!), 200);
    expect(await unread()).toBe(2);
    // Repeating is a no-op, and an older snapshot never raises the count.
    await json(read(ids[0]!), 200);
    expect(await unread()).toBe(2);
    // Read through the last message: nothing is left.
    await json(read(ids[3]!), 200);
    expect(await unread()).toBe(0);
    await json(read(ids[0]!), 200);
    expect(await unread()).toBe(0);

    // A message from another conversation, or one that does not exist, is a 404.
    await json(read(foreign!.id), 404);
    await json(read("missing-message"), 404);
    // The body is required.
    await json(call(staffA, "POST", `${base}/${conv.id}/read`), 422);
    // Another workspace cannot read this conversation at all.
    await json(
      call(ownerB, "POST", `${inbox(orgB)}/conversations/${conv.id}/read`, {
        throughMessageId: ids[0],
      }),
      404,
    );
  }, 60_000);

  it("distinguishes a staff reopen from a visitor reopen in the system message", async () => {
    const base = `${inbox(orgA)}/conversations`;
    const conv = await seedConversation(orgA, { status: "closed" });
    await json(call(staffA, "POST", `${base}/${conv.id}/reopen`), 200);
    await json(call(staffA, "POST", `${base}/${conv.id}/resolve`), 200);
    await recordVisitorMessage({
      workspaceId: orgA,
      conversationId: conv.id,
      content: "hello again",
    });
    const systemTexts = (
      await db
        .select({ content: message.content })
        .from(message)
        .where(
          and(
            eq(message.conversationId, conv.id),
            eq(message.senderType, "system"),
          ),
        )
    ).map((r) => r.content);
    expect(systemTexts).toEqual(
      expect.arrayContaining([
        expect.stringContaining("reopened by a teammate"),
        expect.stringContaining("reopened by a new visitor message"),
      ]),
    );
  }, 60_000);
  it("takes the conversation row before the audit lock in the Chatwoot webhook", async () => {
    // A staff transition holds the row (FOR UPDATE) and then audits; the
    // webhook must queue on the row instead of taking the audit lock first.
    // Under the old order (audit, then message insert) this deadlocks.
    const conv = await seedConversation(orgA, { status: "escalated" });
    const secret = `i160-secret-${RUN_ID}`;
    const accountId = `acct-lock-${RUN_ID}`;
    const externalId = `cw-lock-${RUN_ID}`;
    await db.insert(chatwootMapping).values({
      workspaceId: orgA,
      conversationId: conv.id,
      chatwootAccountId: accountId,
      chatwootInboxId: "inbox-1",
      chatwootConversationId: externalId,
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: (pid: number) => void;
    const hasRowLock = new Promise<number>((resolve) => {
      locked = resolve;
    });
    const staff = db.transaction(async (tx) => {
      await tx
        .select({ id: conversation.id })
        .from(conversation)
        .where(eq(conversation.id, conv.id))
        .for("update");
      const [self] = await tx.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
      );
      locked(self!.pid);
      await gate;
      await recordAuditEvent(
        {
          workspaceId: orgA,
          actorType: "user",
          actorId: staffA.id,
          action: "conversation.update",
          resourceType: "conversation",
          resourceId: conv.id,
          diff: { test: "lock-order" },
        },
        tx,
      );
    });
    const staffPid = await hasRowLock;
    const payload = JSON.stringify({
      id: `msg-lock-${RUN_ID}`,
      event: "message_created",
      message_type: "outgoing",
      content: "reply from chatwoot",
      account: { id: accountId },
      conversation: { id: externalId },
    });
    const webhook = Promise.resolve(
      createEscalationRouter(secret).request(
        "http://localhost/webhooks/chatwoot",
        {
          method: "POST",
          headers: {
            "x-chatwoot-signature": `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`,
            "x-chatwoot-timestamp": String(Math.floor(Date.now() / 1000)),
          },
          body: payload,
        },
      ),
    );
    let blocked = false;
    let settled: PromiseSettledResult<unknown>[] = [];
    try {
      for (let i = 0; i < 250 && !blocked; i++) {
        const [row] = await db.execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_stat_activity
              where ${staffPid}::int = any(pg_blocking_pids(pid))`,
        );
        blocked = (row?.waiting ?? 0) > 0;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      release();
      settled = await Promise.allSettled([staff, webhook]);
    }
    expect(blocked).toBe(true);
    expect(settled.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    const res = (settled[1] as PromiseFulfilledResult<Response>).value;
    expect(res.status).toBe(200);
    const stored = await db
      .select({ content: message.content })
      .from(message)
      .where(
        and(
          eq(message.conversationId, conv.id),
          eq(message.senderType, "human"),
        ),
      );
    expect(stored.map((m) => m.content)).toEqual(["reply from chatwoot"]);
  }, 30_000);

  describe("Issue #160: inbox follow-ups", () => {
    let orgC: string;
    let agentC: string;

    beforeAll(async () => {
      orgC = await createOrg(ownerA, `inbox-c-${RUN_ID}`);
      await auth.api.addMember({
        body: { userId: staffA.id, organizationId: orgC, role: "member" },
      });
      const [row] = await db
        .insert(agent)
        .values({ workspaceId: orgC, name: "C", slug: "inbox-c" })
        .returning();
      agentC = row!.id;
    }, 60_000);

    const countsOf = async (actor: Actor, orgId: string) =>
      (
        await json<{ counts: Record<string, number> }>(
          call(actor, "GET", `${inbox(orgId)}/counts`),
          200,
        )
      ).counts;
    const counts = (actor: Actor) => countsOf(actor, orgC);

    it("counts the open queues and closed view for the caller in one call", async () => {
      const otherBefore = await countsOf(ownerB, orgB);
      expect(await counts(staffA)).toEqual({
        open: 0,
        waiting: 0,
        mine: 0,
        unassigned: 0,
        unread: 0,
        closed: 0,
      });
      const seed = (values: Partial<typeof conversation.$inferInsert>) =>
        seedConversation(orgC, { agentId: agentC, ...values });
      await seed({ status: "waiting", unreadCount: 2 });
      await seed({ status: "human_handling", assignedUserId: staffA.id });
      await seed({
        status: "active",
        assignedUserId: ownerA.id,
        unreadCount: 1,
      });
      // Not in the open queues: resolved (only the Closed view counts it),
      // and internal playground threads (never counted).
      await seed({ status: "closed", unreadCount: 4 });
      await seed({ status: "waiting", channel: "playground", unreadCount: 1 });

      expect(await counts(staffA)).toEqual({
        open: 3,
        waiting: 1,
        mine: 1,
        unassigned: 1,
        unread: 2,
        closed: 1,
      });
      // "mine" is per caller; the rest is the workspace's.
      expect(await counts(ownerA)).toMatchObject({ open: 3, mine: 1 });
      // Another workspace's counts are untouched by all of it.
      expect(await countsOf(ownerB, orgB)).toEqual(otherBefore);
    }, 30_000);

    it("exports a transcript as JSON or CSV, notes only on request, audited", async () => {
      const conv = await seedConversation(orgC, {
        agentId: agentC,
        status: "human_handling",
        contactName: "Sara",
      });
      const base = `${inbox(orgC)}/conversations/${conv.id}`;
      for (const [senderType, content] of [
        ["visitor", '=HYPERLINK("http://evil")'],
        ["agent", "Hello, how can I help?\nSecond line"],
        ["note", "internal: VIP customer"],
      ] as const) {
        await db.insert(message).values({
          conversationId: conv.id,
          senderType,
          content,
          createdAt: sql`clock_timestamp()`,
        });
      }

      const plain = await call(staffA, "GET", `${base}/export`);
      expect(plain.status).toBe(200);
      expect(plain.headers.get("content-type")).toContain("application/json");
      expect(plain.headers.get("content-disposition")).toBe(
        `attachment; filename="conversation-${conv.id}.json"`,
      );
      const body = (await plain.json()) as {
        includesInternalNotes: boolean;
        conversation: { id: string; contact: { name: string } | null };
        messages: { sender: string; internalNote: boolean; content: string }[];
      };
      expect(body.includesInternalNotes).toBe(false);
      expect(body.conversation).toMatchObject({
        id: conv.id,
        contact: { name: "Sara" },
      });
      expect(body.messages.map((m) => m.sender)).toEqual(["visitor", "agent"]);

      const withNotes = await json<{
        includesInternalNotes: boolean;
        messages: { sender: string; internalNote: boolean }[];
      }>(call(staffA, "GET", `${base}/export?notes=true`), 200);
      expect(withNotes.includesInternalNotes).toBe(true);
      expect(withNotes.messages.at(-1)).toMatchObject({
        sender: "note",
        internalNote: true,
      });

      const csv = await call(
        staffA,
        "GET",
        `${base}/export?format=csv&notes=true`,
      );
      expect(csv.headers.get("content-type")).toContain("text/csv");
      const text = await csv.text();
      const lines = text.replace(/^\uFEFF/, "").split("\r\n");
      expect(lines[0]).toBe(
        "message_id,created_at,sender,internal_note,delivery_status,content",
      );
      // Formula-looking content is neutralised and quoted.
      expect(text).toContain(`,"'=HYPERLINK(""http://evil"")"`);
      expect(text).toContain(",note,yes,sent,internal: VIP customer");
      expect(text).toContain('"Hello, how can I help?\nSecond line"');

      await json(call(staffA, "GET", `${base}/export?format=xml`), 422);
      // Size-bounded by text volume too, before any body is loaded.
      const big = await seedConversation(orgC, { agentId: agentC });
      await db.insert(message).values({
        conversationId: big.id,
        senderType: "visitor",
        content: "a".repeat(5 * 1024 * 1024 + 1),
      });
      const tooLarge = await json<{ code: string }>(
        call(staffA, "GET", `${inbox(orgC)}/conversations/${big.id}/export`),
        413,
      );
      expect(tooLarge.code).toBe("inbox.export_too_large");
      const audits = await db
        .select({ diff: auditEvent.diff })
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgC),
            eq(auditEvent.resourceId, conv.id),
            eq(auditEvent.action, "conversation.export"),
          ),
        );
      expect(audits.map((a) => a.diff)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ format: "json", includeNotes: false }),
          expect.objectContaining({ format: "csv", includeNotes: true }),
        ]),
      );
    }, 30_000);

    it("keeps notification read state per user; legacy reads stay read", async () => {
      const [fresh, legacy] = await db
        .insert(notification)
        .values([
          { workspaceId: orgC, type: "lead", title: "New lead" },
          {
            workspaceId: orgC,
            type: "system",
            title: "Old",
            readAt: new Date(Date.UTC(2030, 0, 1)),
          },
        ])
        .returning();
      const path = `${inbox(orgC)}/notifications`;
      const unreadIds = async (actor: Actor) =>
        (
          await json<{ notifications: { id: string }[] }>(
            call(actor, "GET", `${path}?unread=true`),
            200,
          )
        ).notifications.map((n) => n.id);

      expect(await unreadIds(staffA)).toEqual([fresh!.id]);
      expect(await unreadIds(ownerA)).toEqual([fresh!.id]);

      expect(
        await json(call(staffA, "POST", `${path}/${fresh!.id}/read`), 200),
      ).toEqual({ updated: 1 });
      // Repeating is a no-op; the teammate's state is untouched.
      expect(
        await json(call(staffA, "POST", `${path}/${fresh!.id}/read`), 200),
      ).toEqual({ updated: 0 });
      expect(await unreadIds(staffA)).toEqual([]);
      expect(await unreadIds(ownerA)).toEqual([fresh!.id]);

      const all = await json<{
        notifications: { id: string; readAt: string | null }[];
      }>(call(ownerA, "GET", path), 200);
      expect(all.notifications.find((n) => n.id === legacy!.id)?.readAt).toBe(
        "2030-01-01T00:00:00.000Z",
      );
      expect(
        all.notifications.find((n) => n.id === fresh!.id)?.readAt,
      ).toBeNull();

      expect(await json(call(ownerA, "POST", `${path}/read`), 200)).toEqual({
        updated: 1,
      });
      expect(await unreadIds(ownerA)).toEqual([]);
      const reads = await db
        .select({ userId: notificationRead.userId })
        .from(notificationRead)
        .where(eq(notificationRead.notificationId, fresh!.id));
      expect(reads.map((r) => r.userId).sort()).toEqual(
        [ownerA.id, staffA.id].sort(),
      );
    }, 30_000);

    it("dedupes canned-response titles to the first free name before the unique index", async () => {
      // Runs the migration's dedupe step against a session-temporary
      // canned_response, which shadows the real table inside this transaction.
      const dir = new URL("../../../db/migrations/", import.meta.url);
      const file = readdirSync(dir).find((f) =>
        f.endsWith("_inbox_followups.sql"),
      );
      const dedupe = readFileSync(new URL(file!, dir), "utf8")
        .split("--> statement-breakpoint")
        .map((part) => part.trim())
        .find((part) => part.startsWith("DO $$"));
      expect(dedupe).toBeDefined();
      const rollback = new Error("rollback");
      let titles: Record<string, string> = {};
      await db
        .transaction(async (tx) => {
          await tx.execute(sql`create temp table canned_response (
            id text primary key, workspace_id text not null,
            title text not null, created_at timestamp not null) on commit drop`);
          await tx.execute(sql`insert into canned_response values
            ('a', 'w1', 'X (2)', '2030-01-01 00:00'),
            ('b', 'w1', 'X', '2030-01-01 00:01'),
            ('c', 'w1', 'X', '2030-01-01 00:02'),
            ('d', 'w1', 'X', '2030-01-01 00:03'),
            ('e', 'w2', 'X', '2030-01-01 00:04')`);
          await tx.execute(sql.raw(dedupe!));
          const rows = await tx.execute<{ id: string; title: string }>(
            sql`select id, title from canned_response order by id`,
          );
          titles = Object.fromEntries([...rows].map((r) => [r.id, r.title]));
          throw rollback;
        })
        .catch((error: unknown) => {
          if (error !== rollback) throw error;
        });
      expect(titles).toEqual({
        a: "X (2)",
        b: "X",
        c: "X (3)",
        d: "X (4)",
        e: "X",
      });
    });

    it("enforces canned response titles with the unique index under concurrency", async () => {
      const path = `${inbox(orgC)}/canned-responses`;
      const title = `Race ${RUN_ID}`;
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          call(ownerA, "POST", path, { title, body: "same title" }),
        ),
      );
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        201, 409, 409, 409, 409, 409,
      ]);
      const rows = await db
        .select({ id: cannedResponse.id })
        .from(cannedResponse)
        .where(
          and(
            eq(cannedResponse.workspaceId, orgC),
            eq(cannedResponse.title, title),
          ),
        );
      expect(rows).toHaveLength(1);
      // A rename onto a taken title is a 409 from the index, not a 500.
      const other = await json<{ cannedResponse: { id: string } }>(
        call(ownerA, "POST", path, { title: `${title} b`, body: "b" }),
        201,
      );
      const clash = await json<{ code: string }>(
        call(ownerA, "PATCH", `${path}/${other.cannedResponse.id}`, { title }),
        409,
      );
      expect(clash.code).toBe("canned_response.title_conflict");
    }, 30_000);
  });
});
