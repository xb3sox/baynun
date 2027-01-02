/**
 * The browser names each message with a random key. A repeat of the same
 * message, after its answer was lost, is never stored again, and never opens
 * a chat to someone it does not belong to.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  allowedDomain,
  conversation,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  getOrCreateWidgetIdentitySecret,
  signWidgetIdentity,
} from "../modules/widget/identity";

import type { StreamGenerationInput } from "../modules/core/contracts";

const AI_TEXT = "We are open from nine to five.";

const spy = vi.hoisted(() => ({
  modelCalls: 0,
  // When set, a generation waits on it (a rejection fails the generation).
  hold: null as Promise<void> | null,
  // How many lookups of a stored message miss, as in a true race.
  missLookups: 0,
}));

vi.mock("../modules/chat/message-key", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/message-key")>();
  return {
    ...actual,
    findStartedConversation: (
      ...args: Parameters<typeof actual.findStartedConversation>
    ) =>
      spy.missLookups > 0
        ? Promise.resolve(void (spy.missLookups -= 1))
        : actual.findStartedConversation(...args),
    findKeyedMessageId: (
      ...args: Parameters<typeof actual.findKeyedMessageId>
    ) =>
      spy.missLookups > 0
        ? Promise.resolve(void (spy.missLookups -= 1))
        : actual.findKeyedMessageId(...args),
  };
});

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () => ({
      calculateCost: () => 0.001,
      streamText: async (input: StreamGenerationInput) => {
        spy.modelCalls += 1;
        if (spy.hold) await spy.hold;
        return {
          toUIMessageStreamResponse: () =>
            actual.createStaticStreamResponse(AI_TEXT, async () => {
              await input.onFinish?.({
                model: input.model,
                text: AI_TEXT,
                promptTokens: 10,
                completionTokens: 5,
                durationMs: 1,
                ttftMs: 1,
              });
            }),
          textStream: (async function* () {
            yield AI_TEXT;
          })(),
          getMetrics: async () => ({
            promptTokens: 10,
            completionTokens: 5,
            estimatedCostUsd: 0.001,
            latencyMs: 1,
          }),
        };
      },
    }),
  };
});

vi.mock("../modules/retrieval/retrieval-service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../modules/retrieval/retrieval-service")
    >();
  return {
    ...actual,
    retrieveWorkspaceChunks: async () => ({
      chunks: [
        {
          chunkId: "chunk-fake",
          score: 0.99,
          denseScore: 0.99,
          content: "Opening hours: nine to five.",
          sourceId: "src-fake",
        },
      ],
      maxDenseScore: 0.99,
      retrievalMs: 1,
    }),
  };
});

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.key-example.com";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const QUESTION = "When are you open?";
const orgIds: string[] = [];
const userIds: string[] = [];

const newKey = () => crypto.randomUUID().replaceAll("-", "");
const newVisitor = () => `vis_${newKey()}`;

interface Turn {
  agentId?: string;
  text?: string;
  visitorId?: string;
  messageKey?: string;
  conversationId?: string;
  token?: string;
  retryOfMessageId?: string;
  userId?: string;
  asksForPerson?: boolean;
}

const chatsOf = (visitorId: string) =>
  db
    .select({ id: conversation.id })
    .from(conversation)
    .where(eq(conversation.visitorId, visitorId));

const textsOf = async (conversationId: string) =>
  (
    await db
      .select({ senderType: message.senderType, content: message.content })
      .from(message)
      .where(eq(message.conversationId, conversationId))
      .orderBy(message.createdAt)
  ).map((m) => `${m.senderType}: ${m.content}`);

describe("a message the browser sends again is stored once", () => {
  let first: typeof agent.$inferSelect;
  let second: typeof agent.$inferSelect;
  let secret: string;

  beforeAll(async () => {
    const signUp = await auth.api.signUpEmail({
      body: {
        email: `key-${RUN_ID}@example.com`,
        password: "TestPassword123!",
        name: "Key Owner",
      },
    });
    userIds.push(signUp.user.id);
    const org = await auth.api.createOrganization({
      body: {
        name: `Key Org ${RUN_ID}`,
        slug: `key-${RUN_ID}`,
        userId: signUp.user.id,
      },
    });
    if (!org) throw new Error("Failed to create test organization");
    orgIds.push(org.id);
    secret = await getOrCreateWidgetIdentitySecret(org.id);
    const created = await db
      .insert(agent)
      .values(
        ["a", "b"].map((name) => ({
          workspaceId: org.id,
          name,
          slug: `key-${name}-${RUN_ID}`,
          status: "active" as const,
        })),
      )
      .returning();
    const [a, b] = created;
    if (!a || !b) throw new Error("agent insert failed");
    first = a;
    second = b;
    await db.insert(allowedDomain).values(
      created.map((row) => ({
        agentId: row.id,
        domain: new URL(SITE).host,
      })),
    );
  }, 30_000);

  afterAll(async () => {
    if (orgIds.length > 0) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  beforeEach(() => {
    spy.modelCalls = 0;
    spy.hold = null;
    spy.missLookups = 0;
  });

  const post = async (turn: Turn) =>
    appRouter.request(
      `${ORIGIN}/api/widget/${turn.agentId ?? first.id}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: SITE,
          ...(turn.token ? { "x-visitor-token": turn.token } : {}),
          ...(turn.userId
            ? {
                "x-widget-user-id": turn.userId,
                "x-widget-user-signature": signWidgetIdentity(
                  secret,
                  turn.userId,
                ),
              }
            : {}),
        },
        body: JSON.stringify({
          visitorId: turn.visitorId,
          messageKey: turn.messageKey,
          conversationId: turn.conversationId,
          ...(turn.asksForPerson
            ? { channel: "hosted", requestHandoff: true }
            : {}),
          messages: [{ role: "user", content: turn.text ?? QUESTION }],
        }),
      },
    );

  const send = async (turn: Turn) => {
    const res = await post(turn);
    return {
      status: res.status,
      text: await res.text(),
      conversationId: res.headers.get("X-Conversation-Id") ?? "",
      token: res.headers.get("X-Visitor-Token") ?? "",
      messageId: res.headers.get("X-Visitor-Message-Id"),
    };
  };

  it("repeats a later message: one copy, and its stored answer", async () => {
    const visitorId = newVisitor();
    const start = await send({ visitorId, messageKey: newKey(), text: "Hi" });
    const { conversationId, token } = start;
    const messageKey = newKey();
    const turn = { visitorId, messageKey, conversationId, token };

    const sent = await send(turn);
    const again = await send(turn);

    expect(again.status).toBe(200);
    expect(again.messageId).toBe(sent.messageId);
    expect(again.text).toContain(JSON.stringify(AI_TEXT));
    expect(spy.modelCalls).toBe(2);
    expect(await textsOf(conversationId)).toEqual([
      "visitor: Hi",
      `agent: ${AI_TEXT}`,
      `visitor: ${QUESTION}`,
      `agent: ${AI_TEXT}`,
    ]);
  }, 30_000);

  it("answers a retry that names both the stored message and its key", async () => {
    const visitorId = newVisitor();
    const messageKey = newKey();
    const sent = await send({ visitorId, messageKey });
    const { conversationId, token, messageId } = sent;
    const again = await send({
      visitorId,
      messageKey,
      conversationId,
      token,
      retryOfMessageId: messageId ?? "",
    });

    expect(again.status).toBe(200);
    expect(again.messageId).toBe(messageId);
    expect(again.text).toContain(JSON.stringify(AI_TEXT));
    expect(await textsOf(conversationId)).toHaveLength(2);
  }, 30_000);

  it("repeats a first message: one chat, with a token that works", async () => {
    const visitorId = newVisitor();
    const messageKey = newKey();
    const lost = await send({ visitorId, messageKey });
    const again = await send({ visitorId, messageKey });

    expect(again.status).toBe(200);
    expect(again.conversationId).toBe(lost.conversationId);
    expect(again.text).toContain(JSON.stringify(AI_TEXT));
    expect(await chatsOf(visitorId)).toHaveLength(1);
    expect(await textsOf(lost.conversationId)).toHaveLength(2);

    const read = await appRouter.request(
      `${ORIGIN}/api/widget/${first.id}/conversations/${again.conversationId}/messages`,
      { headers: { origin: SITE, "x-visitor-token": again.token } },
    );
    expect(read.status).toBe(200);
    const { messages } = (await read.json()) as {
      messages: { messageKey?: string }[];
    };
    // The browser knows its own message again; the whole key stays with it.
    const [named, answer] = messages;
    expect(named?.messageKey).toBe(messageKey.slice(0, 16));
    expect(answer).not.toHaveProperty("messageKey");
  }, 30_000);

  it("writes no answer to a repeated request for a person", async () => {
    const visitorId = newVisitor();
    const messageKey = newKey();
    const turn = { visitorId, messageKey, asksForPerson: true };
    const lost = await send(turn);
    const again = await send(turn);

    expect(again.status).toBe(200);
    expect(again.conversationId).toBe(lost.conversationId);
    expect(spy.modelCalls).toBe(0);
    expect(await textsOf(lost.conversationId)).toEqual([
      `visitor: ${QUESTION}`,
    ]);
  }, 30_000);

  it("keeps the same words under a new key as a new message", async () => {
    const visitorId = newVisitor();
    const start = await send({ visitorId, messageKey: newKey() });
    const { conversationId, token } = start;
    await send({ visitorId, messageKey: newKey(), conversationId, token });
    expect(await textsOf(conversationId)).toHaveLength(4);
  }, 30_000);

  it("gives another visitor with the same key a chat of their own", async () => {
    const messageKey = newKey();
    const mine = await send({ visitorId: newVisitor(), messageKey });
    const theirs = await send({ visitorId: newVisitor(), messageKey });

    expect(theirs.status).toBe(200);
    expect(theirs.conversationId).not.toBe(mine.conversationId);
    expect(await textsOf(mine.conversationId)).toHaveLength(2);
    expect(await textsOf(theirs.conversationId)).toHaveLength(2);
  }, 30_000);

  it("keeps two agents apart", async () => {
    const visitorId = newVisitor();
    const messageKey = newKey();
    const one = await send({ visitorId, messageKey });
    const two = await send({ visitorId, messageKey, agentId: second.id });

    expect(two.status).toBe(200);
    expect(two.conversationId).not.toBe(one.conversationId);
    expect(await chatsOf(visitorId)).toHaveLength(2);
  }, 30_000);

  it("never opens one signed-in user's chat for another", async () => {
    const visitorId = newVisitor();
    const messageKey = newKey();
    const mine = await send({ visitorId, messageKey, userId: "user-a" });

    for (const userId of ["user-b", undefined]) {
      const other = await send({ visitorId, messageKey, userId });
      expect(other.status).toBe(200);
      expect(other.conversationId).not.toBe(mine.conversationId);
    }
    expect(await textsOf(mine.conversationId)).toHaveLength(2);

    const again = await send({ visitorId, messageKey, userId: "user-a" });
    expect(again.conversationId).toBe(mine.conversationId);
  }, 30_000);

  it("stores a first message that arrives twice at once in one chat", async () => {
    const visitorId = newVisitor();
    const messageKey = newKey();
    let release!: () => void;
    spy.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Both look before either is stored: the database settles it.
    spy.missLookups = 2;
    const both = [
      post({ visitorId, messageKey }),
      post({ visitorId, messageKey }),
    ];
    const refused = await Promise.race(both);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: "chat.retry_in_flight",
    });
    // Another site's page may read where the answer will be.
    expect(refused.headers.get("access-control-allow-origin")).toBe("*");
    expect(refused.headers.get("access-control-expose-headers")).toContain(
      "X-Conversation-Id",
    );
    const conversationId = refused.headers.get("X-Conversation-Id") ?? "";
    const token = refused.headers.get("X-Visitor-Token") ?? "";

    release();
    const done = await Promise.all(both);
    for (const res of done) if (!res.bodyUsed) await res.text();
    expect(new Set(done.map((res) => res.status))).toEqual(new Set([200, 409]));

    expect(spy.modelCalls).toBe(1);
    expect((await chatsOf(visitorId)).map((chat) => chat.id)).toEqual([
      conversationId,
    ]);
    expect(await textsOf(conversationId)).toHaveLength(2);
    // The refused one can read the answer where it was told to.
    const read = await appRouter.request(
      `${ORIGIN}/api/widget/${first.id}/conversations/${conversationId}/messages`,
      { headers: { origin: SITE, "x-visitor-token": token } },
    );
    expect(read.status).toBe(200);
  }, 30_000);

  it("stores a later message that arrives twice at once one time", async () => {
    const visitorId = newVisitor();
    const start = await send({ visitorId, messageKey: newKey() });
    const { conversationId, token } = start;
    const turn = { visitorId, messageKey: newKey(), conversationId, token };
    spy.missLookups = 2;
    const both = await Promise.all([post(turn), post(turn)]);
    await Promise.all(both.map((res) => res.text()));

    for (const res of both) expect([200, 409]).toContain(res.status);
    expect(both.some((res) => res.status === 200)).toBe(true);
    expect(await textsOf(conversationId)).toHaveLength(4);
  }, 30_000);

  it("works as before for a browser that sends no key", async () => {
    const visitorId = newVisitor();
    const start = await send({ visitorId });
    await send({ visitorId });
    expect(await chatsOf(visitorId)).toHaveLength(2);

    const { conversationId, token } = start;
    await send({ visitorId, conversationId, token });
    const rows = await db
      .select({ providerMessageId: message.providerMessageId })
      .from(message)
      .where(eq(message.conversationId, conversationId));
    expect(rows.map((row) => row.providerMessageId)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  }, 30_000);

  it.each(["", "short", "wamid.1", "A".repeat(32), `${"a".repeat(32)}\n`])(
    "refuses a key that is not one: %j",
    async (messageKey) => {
      const res = await send({ visitorId: newVisitor(), messageKey });
      expect(res.status).toBe(422);
    },
  );
});
