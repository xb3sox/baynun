/**
 * Issue #1058: waiting customers come first, longest wait on top. The order
 * is the server's, so it holds across pages, filters and search, and a new
 * message never moves a waiting row.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq, inArray } from "@workspace/db";
import {
  agent,
  conversation,
  message,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import {
  recordVisitorMessage,
  transitionConversation,
} from "../modules/escalation/handoff";
import { SYSTEM_MESSAGES } from "../modules/escalation/system-messages";
import { getConversation, listConversations } from "../modules/inbox/service";

const RUN_ID = generateId().slice(0, 8).toLowerCase();
const ORG = `i1058-a-${RUN_ID}`;
const OTHER = `i1058-b-${RUN_ID}`;
const agents = new Map<string, string>();

/** Minutes after a fixed start: later is a bigger number. */
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));

async function seed(
  workspaceId: string,
  name: string,
  values: Partial<typeof conversation.$inferInsert>,
  waitsSince?: number,
) {
  const id = `${workspaceId}-${name}`;
  await db.insert(conversation).values({
    id,
    workspaceId,
    agentId: agents.get(workspaceId)!,
    visitorId: `v-${name}`,
    title: name,
    channel: "widget",
    createdAt: at(0),
    handlingMode: values.status === "waiting" ? "human" : "ai",
    ...values,
  });
  if (waitsSince !== undefined) {
    await db.insert(message).values({
      conversationId: id,
      senderType: "system",
      content: SYSTEM_MESSAGES.escalate,
      createdAt: at(waitsSince),
    });
  }
  return id;
}

interface Filters {
  workspaceId?: string;
  limit?: number;
  status?: "open" | "waiting" | "closed" | "active";
  q?: string;
  unreadOnly?: boolean;
  cursor?: string;
}

const page = ({ workspaceId = ORG, limit = 100, ...rest }: Filters = {}) =>
  listConversations({ workspaceId, userId: "nobody", limit, ...rest });

const titles = async (filters?: Filters) =>
  (await page(filters)).conversations.map((row) => row.title);

async function walk(filters: Filters) {
  const seen: (string | null)[] = [];
  let cursor: string | undefined;
  do {
    const result = await page({ ...filters, cursor });
    seen.push(...result.conversations.map((row) => row.title));
    cursor = result.nextCursor ?? undefined;
  } while (cursor);
  return seen;
}

beforeAll(async () => {
  for (const id of [ORG, OTHER]) {
    await db
      .insert(organization)
      .values({ id, name: id, slug: id, createdAt: new Date() });
    const [row] = await db
      .insert(agent)
      .values({ workspaceId: id, name: "Agent", slug: "agent" })
      .returning();
    agents.set(id, row!.id);
  }
  // The longest wait has the oldest activity: by activity it would be last.
  await seed(
    ORG,
    "waits-longest",
    { status: "waiting", lastMessageAt: at(10) },
    10,
  );
  await seed(
    ORG,
    "waits-less",
    { status: "waiting", lastMessageAt: at(90), unreadCount: 2 },
    30,
  );
  await seed(
    ORG,
    "waits-least",
    { status: "waiting", lastMessageAt: at(40), pinned: true },
    40,
  );
  await seed(ORG, "pinned", { pinned: true, lastMessageAt: at(50) });
  await seed(ORG, "newest", { lastMessageAt: at(100), unreadCount: 1 });
  await seed(ORG, "older", { status: "human_handling", lastMessageAt: at(60) });
  await seed(ORG, "closed", { status: "closed", lastMessageAt: at(70) });
  await seed(OTHER, "foreign", { status: "waiting", lastMessageAt: at(1) }, 1);
}, 60_000);

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, [ORG, OTHER]));
});

const ORDER = [
  "waits-longest",
  "waits-less",
  "waits-least",
  "pinned",
  "newest",
  "closed",
  "older",
];

describe("Issue #1058: waiting customers first", () => {
  it("puts the longest wait on top, then pinned, then the latest activity", async () => {
    expect(await titles()).toEqual(ORDER);
  });

  it.each([1, 2, 3, 4])("keeps the order across pages of %i", async (limit) => {
    expect(await walk({ limit })).toEqual(ORDER);
  });

  it("keeps it with a view, a filter and a search", async () => {
    expect(await titles({ status: "open" })).toEqual(
      ORDER.filter((title) => title !== "closed"),
    );
    expect(await titles({ status: "waiting" })).toEqual(ORDER.slice(0, 3));
    expect(await titles({ status: "closed" })).toEqual(["closed"]);
    expect(await titles({ unreadOnly: true })).toEqual([
      "waits-less",
      "newest",
    ]);
    expect(await titles({ q: "es" })).toEqual([
      "waits-longest",
      "waits-less",
      "newest",
    ]);
    expect(await walk({ q: "es", limit: 1 })).toHaveLength(3);
  });

  it("never lists another workspace's waiting customer", async () => {
    expect(await titles({ workspaceId: OTHER })).toEqual(["foreign"]);
    expect(await titles()).not.toContain("foreign");
    // Not with a cursor from there either.
    const { nextCursor } = await page({ limit: 1 });
    expect(await titles({ workspaceId: OTHER, cursor: nextCursor! })).toEqual(
      [],
    );
  });

  it("a cursor from before the change continues after the waiting rows", async () => {
    const cursor = Buffer.from(
      JSON.stringify({
        pinned: true,
        at: "2026-01-01 00:50:00",
        id: `${ORG}-pinned`,
      }),
    ).toString("base64url");
    expect(await titles({ cursor })).toEqual(["newest", "closed", "older"]);
  });
});

describe("Issue #1058: when the wait started", () => {
  const since = async (id: string) =>
    (await getConversation({ workspaceId: ORG, userId: "nobody" }, id))
      .waitingSince;

  it("is the handoff, not the last message, and null when nobody waits", async () => {
    const waiting = await page({ status: "waiting", limit: 1 });
    expect(waiting.conversations[0]?.waitingSince).toEqual(at(10));
    expect(await since(`${ORG}-waits-less`)).toEqual(at(30));
    expect(await since(`${ORG}-older`)).toBeNull();
  });

  it("falls back to the conversation's start for a child ticket", async () => {
    const id = await seed(ORG, "ticket", {
      status: "waiting",
      createdAt: at(200),
      lastMessageAt: at(500),
      parentConversationId: `${ORG}-older`,
    });
    expect(await since(id)).toEqual(at(200));
    await db.delete(conversation).where(eq(conversation.id, id));
  });

  it("starts again with a new handoff, and a customer message does not move it", async () => {
    const id = await seed(ORG, "again", { lastMessageAt: at(5) });
    const move = (event: "escalate" | "resume_ai") =>
      transitionConversation({
        workspaceId: ORG,
        conversationId: id,
        event,
        actor: { type: "system" },
      });
    await move("escalate");
    const first = await since(id);
    expect(first).toBeInstanceOf(Date);

    await recordVisitorMessage({
      workspaceId: ORG,
      conversationId: id,
      content: "hello?",
    });
    expect(await since(id)).toEqual(first);
    expect((await titles({ status: "waiting" })).at(-1)).toBe("again");

    await move("resume_ai");
    expect(await since(id)).toBeNull();
    await move("escalate");
    expect((await since(id))!.getTime()).toBeGreaterThan(first!.getTime());
    await db.delete(conversation).where(eq(conversation.id, id));
  });
});
