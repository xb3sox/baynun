/**
 * Issue #1026: deleting content never gives quota or AI spend back, and never
 * counts it twice. Migration 0116 keeps the counts of what is deleted.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray, sql } from "@workspace/db";
import {
  agent,
  aiCostEvent,
  contact,
  conversation,
  message,
  organization,
  user,
  whatsappEventSend,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  checkWorkspaceSpendCap,
  getWorkspaceMonthlySpendUsd,
} from "../modules/abuse/service";
import {
  checkWorkspaceChatQuota,
  countMonthlyWebLookups,
  getWorkspaceQuotaUsage,
} from "../modules/billing/entitlements";
import { sweepExpiredConversations } from "../modules/privacy/retention";
import { eraseEventSends } from "../modules/whatsapp/event-templates";

vi.mock("@workspace/storage/server", async (original) => ({
  ...(await original<object>()),
  listObjects: async () => ({ paths: [] }),
  deleteObject: async () => undefined,
}));

const ORIGIN = "http://localhost:3000";
const RUN_ID = crypto.randomUUID().slice(0, 8);
/** A month no other row is in: usage is read at a fixed time. */
const NOW = new Date("2031-06-15T12:00:00.000Z");
const JUNE = new Date("2031-06-10T08:00:00.000Z");
const MAY = new Date("2031-05-20T08:00:00.000Z");
const orgIds: string[] = [];
let cookie = "";
let userId = "";

const call = (method: string, path: string, body?: unknown) =>
  appRouter.request(`${ORIGIN}${path}`, {
    method,
    headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function createWorkspace() {
  const slug = `usage-${RUN_ID}-${orgIds.length}`;
  const res = await call("POST", "/api/auth/organization/create", {
    name: slug,
    slug,
  });
  expect(res.status).toBe(200);
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  // The Free plan: 50 conversations a month.
  await db
    .update(organization)
    .set({ trialEndsAt: null })
    .where(eq(organization.id, id));
  return { id, agentId: await createAgent(id) };
}

async function createAgent(workspaceId: string) {
  const [row] = await db
    .insert(agent)
    .values({ workspaceId, name: "Bot", slug: `b-${crypto.randomUUID()}` })
    .returning({ id: agent.id });
  return row!.id;
}

async function createThread(
  ws: { id: string; agentId: string },
  values: Partial<typeof conversation.$inferInsert> = {},
) {
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId: ws.id,
      agentId: ws.agentId,
      visitorId: `v-${crypto.randomUUID()}`,
      channel: "widget",
      ...values,
    })
    .returning({ id: conversation.id });
  return row!.id;
}

const reply = (
  conversationId: string,
  metadata: Record<string, unknown> | null = { creditMultiplier: 1 },
  createdAt = JUNE,
) => ({
  conversationId,
  senderType: "agent" as const,
  content: "private answer",
  metadata,
  createdAt,
});

const cost = (
  ws: { id: string; agentId: string },
  estimatedCostUsd: string,
  createdAt?: Date,
  model = "m",
) => ({
  workspaceId: ws.id,
  agentId: ws.agentId,
  model,
  promptTokens: 1,
  completionTokens: 1,
  estimatedCostUsd,
  ...(createdAt ? { createdAt } : {}),
});

const usageAt = async (workspaceId: string, now = NOW) => {
  const quota = await checkWorkspaceChatQuota(workspaceId, undefined, now);
  return { credits: quota.used, conversations: quota.conversationsUsed };
};

/** Lets a statement reach the lock it has to wait for. */
const untilBlocked = async (waiting = 1) => {
  await vi.waitFor(
    async () => {
      const [row] = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`,
      );
      expect(row?.n).toBeGreaterThanOrEqual(waiting);
    },
    { timeout: 5_000, interval: 20 },
  );
};

/** A reply a store event queued in each thread, and the event keys. */
async function createEventSends(workspaceId: string, threads: string[]) {
  const eventKeys: string[] = [];
  for (const thread of threads) {
    const [row] = await db
      .insert(message)
      .values(reply(thread, null))
      .returning({ id: message.id });
    const eventKey = `usage:${crypto.randomUUID()}`;
    await db.insert(whatsappEventSend).values({
      workspaceId,
      event: "order_created",
      eventKey,
      status: "queued",
      messageId: row!.id,
    });
    eventKeys.push(eventKey);
  }
  return eventKeys;
}

const eraseSends = (eventKeys: string[]) =>
  eraseEventSends(
    { eventKeys },
    {
      action: "integration.shopify_data_erased",
      resourceType: "integration",
      resourceId: "shop",
      diff: {},
    },
  );

beforeAll(async () => {
  const email = `usage-${RUN_ID}@example.com`;
  const password = "TestPassword123!";
  const signUp = await auth.api.signUpEmail({
    body: { email, password, name: "Owner" },
  });
  userId = signUp.user.id;
  await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId));
  const res = await call("POST", "/api/auth/sign-in/email", {
    email,
    password,
  });
  cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
}, 60_000);

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, orgIds));
  await db.delete(user).where(eq(user.id, userId));
});

describe("Issue #1026: usage survives deletes", () => {
  it("still reads 50 conversations and $4.90 after the agent is deleted", async () => {
    const ws = await createWorkspace();
    const now = new Date();
    for (let i = 0; i < 50; i += 1) {
      await db
        .insert(message)
        .values(reply(await createThread(ws), { creditMultiplier: 1 }, now));
    }
    await db
      .insert(aiCostEvent)
      .values([cost(ws, "4.9"), cost(ws, "0", undefined, "web:search:x")]);

    const res = await call(
      "DELETE",
      `/api/organizations/${ws.id}/agents/${ws.agentId}`,
    );
    expect(res.status).toBe(200);

    expect(await checkWorkspaceChatQuota(ws.id)).toMatchObject({
      allowed: false,
      used: 50,
      conversationsUsed: 50,
    });
    expect(await getWorkspaceQuotaUsage(ws.id)).toMatchObject({
      agentsCount: 0,
      monthlyMessagesUsed: 50,
    });
    expect((await checkWorkspaceSpendCap(ws.id)).currentSpendUsd).toBe(4.9);
    expect(await countMonthlyWebLookups(ws.id)).toBe(1);

    // The billing page reads the same numbers.
    const page = await call(
      "GET",
      `/api/billing/entitlements?referenceId=${ws.id}`,
    );
    expect(await page.json()).toMatchObject({
      usage: { monthlyMessagesUsed: 50, monthlyConversationsUsed: 50 },
    });
  }, 60_000);

  it("keeps the usage of an erased contact, without personal data", async () => {
    const ws = await createWorkspace();
    const [person] = await db
      .insert(contact)
      .values({ workspaceId: ws.id, name: "Sara", phone: "+966500000123" })
      .returning({ id: contact.id });
    const thread = await createThread(ws, { contactId: person!.id });
    await db
      .insert(message)
      .values([reply(thread), reply(thread, { creditMultiplier: 17 })]);
    const before = await usageAt(ws.id);
    expect(before).toEqual({ credits: 18, conversations: 1 });

    const res = await call(
      "POST",
      `/api/organizations/${ws.id}/privacy/contacts/${person!.id}/erase`,
      { confirm: person!.id },
    );
    expect(res.status).toBe(200);
    expect(await usageAt(ws.id)).toEqual(before);

    const kept = await db.execute(
      sql`select * from deleted_usage where workspace_id = ${ws.id}`,
    );
    expect(kept).toEqual([
      {
        id: expect.any(String),
        workspace_id: ws.id,
        period: "2031-06",
        conversations: 1,
        credits: "18",
      },
    ]);
  });

  it("keeps past months when the retention sweep deletes them", async () => {
    const ws = await createWorkspace();
    await db
      .update(organization)
      .set({ conversationRetentionDays: 90 })
      .where(eq(organization.id, ws.id));
    const thread = await createThread(ws, {
      createdAt: MAY,
      lastMessageAt: MAY,
    });
    await db
      .insert(message)
      .values(reply(thread, { creditMultiplier: 1 }, MAY));

    const swept = await sweepExpiredConversations({
      workspaceId: ws.id,
      now: new Date("2031-10-01T00:00:00.000Z"),
    });
    expect(swept.deleted).toBe(1);
    expect(await usageAt(ws.id, MAY)).toEqual({ credits: 1, conversations: 1 });
    expect(await usageAt(ws.id)).toEqual({ credits: 0, conversations: 0 });
  });

  it("weighs and dates deleted replies exactly as live ones", async () => {
    const ws = await createWorkspace();
    const thread = await createThread(ws);
    const live = await createThread(ws);
    const lastOfMay = new Date("2031-05-31T23:59:59.999Z");
    const firstOfJune = new Date("2031-06-01T00:00:00.000Z");
    await db.insert(message).values([
      reply(thread, { creditMultiplier: 17 }, lastOfMay),
      reply(thread, { creditMultiplier: 0.4 }, firstOfJune),
      reply(thread, null),
      reply(thread, { citations: [] }),
      reply(thread, { creditMultiplier: "999" }),
      reply(thread, { creditMultiplier: 0 }),
      reply(thread, { creditMultiplier: -3 }),
      reply(thread, { quotaExceeded: true, creditMultiplier: 17 }),
      { ...reply(thread, { creditMultiplier: 9 }), senderType: "visitor" },
      // Only notices: credits, but not an answered conversation.
      reply(await createThread(ws), null),
      reply(live, { creditMultiplier: 0.4 }),
    ]);
    const june = await usageAt(ws.id);
    const may = await usageAt(ws.id, MAY);
    // 0.4 + 5 legacy or malformed + 1 notice + 0.4, rounded up once.
    expect(june).toEqual({ credits: 7, conversations: 2 });
    expect(may).toEqual({ credits: 17, conversations: 1 });

    await db.delete(conversation).where(eq(conversation.id, thread));
    expect(await usageAt(ws.id)).toEqual(june);
    expect(await usageAt(ws.id, MAY)).toEqual(may);

    // Everything else goes: still the same.
    await db.delete(conversation).where(eq(conversation.workspaceId, ws.id));
    expect(await usageAt(ws.id)).toEqual(june);
    expect(await usageAt(ws.id, MAY)).toEqual(may);
  });

  it("counts a message deleted on its own once, also after its thread goes", async () => {
    const ws = await createWorkspace();
    const thread = await createThread(ws);
    const [notice] = await db
      .insert(message)
      .values([reply(thread, null), reply(thread)])
      .returning({ id: message.id });
    const before = await usageAt(ws.id);
    expect(before).toEqual({ credits: 2, conversations: 1 });

    await db.delete(message).where(eq(message.id, notice!.id));
    expect(await usageAt(ws.id)).toEqual(before);
    await db.delete(conversation).where(eq(conversation.id, thread));
    expect(await usageAt(ws.id)).toEqual(before);
  });

  it("does not change usage when conversations are merged, then deleted", async () => {
    const ws = await createWorkspace();
    const [person] = await db
      .insert(contact)
      .values({ workspaceId: ws.id, name: "Merged" })
      .returning({ id: contact.id });
    const target = await createThread(ws, { contactId: person!.id });
    const source = await createThread(ws, { contactId: person!.id });
    await db.insert(message).values([reply(target), reply(source)]);
    const before = await usageAt(ws.id);

    const res = await call(
      "POST",
      `/api/organizations/${ws.id}/inbox/conversations/${target}/merge`,
      { sourceConversationId: source },
    );
    expect(res.status).toBe(200);
    expect(await usageAt(ws.id)).toEqual(before);
    await db
      .delete(conversation)
      .where(inArray(conversation.id, [target, source]));
    expect(await usageAt(ws.id)).toEqual(before);
  });

  it("keeps a reply that is stored while its agent is being deleted", async () => {
    const ws = await createWorkspace();
    const thread = await createThread(ws);
    let deleting: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await tx.insert(message).values(reply(thread));
      deleting = db
        .delete(agent)
        .where(eq(agent.id, ws.agentId))
        .then(() => undefined);
      await untilBlocked();
    });
    await deleting;
    expect(await usageAt(ws.id)).toEqual({ credits: 1, conversations: 1 });
  });

  it("keeps AI spend recorded during and after the agent's delete", async () => {
    const ws = await createWorkspace();
    let late: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await tx.delete(agent).where(eq(agent.id, ws.agentId));
      late = db
        .insert(aiCostEvent)
        .values(cost(ws, "1.5", JUNE))
        .then(() => undefined);
      await untilBlocked();
    });
    await late;
    await db.insert(aiCostEvent).values(cost(ws, "0.25", JUNE));
    expect(await getWorkspaceMonthlySpendUsd(ws.id, NOW)).toBe(1.75);
  });

  it("only touches the workspace of the deleted content", async () => {
    const ws = await createWorkspace();
    const other = await createWorkspace();
    await db
      .insert(message)
      .values([
        reply(await createThread(ws)),
        reply(await createThread(other)),
      ]);
    await db.delete(agent).where(eq(agent.id, ws.agentId));
    expect(await usageAt(other.id)).toEqual({ credits: 1, conversations: 1 });
  });

  it("deletes the kept usage with the workspace", async () => {
    const ws = await createWorkspace();
    await db.insert(message).values(reply(await createThread(ws)));
    await db.delete(agent).where(eq(agent.id, ws.agentId));
    ws.agentId = await createAgent(ws.id);
    await db.insert(message).values(reply(await createThread(ws)));
    await db.insert(aiCostEvent).values(cost(ws, "1", JUNE));

    await db.delete(organization).where(eq(organization.id, ws.id));
    const kept = await db.execute(
      sql`select 1 from deleted_usage where workspace_id = ${ws.id}`,
    );
    expect(kept).toHaveLength(0);
  });

  // Before the fix each of these ended in a deadlock (40P01): the store event
  // erase held a message, or a conversation, the other delete wanted.
  it("erases store event messages while their conversation is deleted", async () => {
    const ws = await createWorkspace();
    const thread = await createThread(ws);
    const eventKeys = await createEventSends(ws.id, [thread]);
    let erasing: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await tx
        .select({ id: conversation.id })
        .from(conversation)
        .where(eq(conversation.id, thread))
        .for("update");
      erasing = eraseSends(eventKeys);
      erasing.catch(() => undefined);
      await untilBlocked();
      await tx.delete(conversation).where(eq(conversation.id, thread));
    });
    await erasing;
    expect(await usageAt(ws.id)).toEqual({ credits: 1, conversations: 0 });
  });

  it("erases store event messages while their agent is deleted", async () => {
    const ws = await createWorkspace();
    const threads = [await createThread(ws), await createThread(ws)].sort();
    const eventKeys = await createEventSends(ws.id, threads);
    let erasing: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await tx
        .select({ id: agent.id })
        .from(agent)
        .where(eq(agent.id, ws.agentId))
        .for("update");
      // A cascade that reached the last conversation first.
      await tx.delete(conversation).where(eq(conversation.id, threads[1]!));
      erasing = eraseSends(eventKeys);
      erasing.catch(() => undefined);
      await untilBlocked();
      await tx.delete(agent).where(eq(agent.id, ws.agentId));
    });
    await erasing;
    expect(await usageAt(ws.id)).toEqual({ credits: 2, conversations: 0 });
  });

  it("erases store event messages while their contact is erased", async () => {
    const ws = await createWorkspace();
    const [person] = await db
      .insert(contact)
      .values({ workspaceId: ws.id, name: "Sara" })
      .returning({ id: contact.id });
    // Stored in the reverse of id order; another transaction holds the middle
    // one until both erases wait.
    const ids = ["c", "b", "a"].map((part) => `${part}-${crypto.randomUUID()}`);
    for (const id of ids) {
      await createThread(ws, { id, contactId: person!.id });
    }
    const eventKeys = await createEventSends(ws.id, ids);
    let both: Promise<[Response, unknown]> | undefined;
    await db.transaction(async (tx) => {
      await tx
        .select({ id: conversation.id })
        .from(conversation)
        .where(eq(conversation.id, ids[1]!))
        .for("update");
      const contactErase = call(
        "POST",
        `/api/organizations/${ws.id}/privacy/contacts/${person!.id}/erase`,
        { confirm: person!.id },
      );
      await untilBlocked();
      both = Promise.all([contactErase, eraseSends(eventKeys)]);
      both.catch(() => undefined);
      await untilBlocked(2);
    });
    const [res] = await both!;
    expect(res.status).toBe(200);
    expect(await usageAt(ws.id)).toEqual({ credits: 3, conversations: 0 });
  });
});
