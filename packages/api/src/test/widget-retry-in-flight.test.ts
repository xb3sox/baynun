/**
 * Issue #399: two concurrent retries of one stored visitor message run one
 * generation. The model gateway counts its calls and can hold a generation
 * open, so the second retry provably overlaps the first.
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
import { issueVisitorToken } from "../modules/widget/visitor-token";

import type { StreamGenerationInput } from "../modules/core/contracts";

const AI_TEXT = "We are open from nine to five.";

const spy = vi.hoisted(() => ({
  modelCalls: 0,
  // When set, a generation waits on it (a rejection fails the generation).
  hold: null as Promise<void> | null,
}));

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
const SITE = "https://shop.retry-example.com";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const QUESTION = "When are you open?";
const orgIds: string[] = [];
const userIds: string[] = [];

function rowsOf(conversationId: string) {
  return db
    .select({
      id: message.id,
      senderType: message.senderType,
      content: message.content,
      metadata: message.metadata,
    })
    .from(message)
    .where(eq(message.conversationId, conversationId));
}

describe("concurrent retries of one visitor message (#399)", () => {
  let found: typeof agent.$inferSelect;

  beforeAll(async () => {
    const signUp = await auth.api.signUpEmail({
      body: {
        email: `retry-${RUN_ID}@example.com`,
        password: "TestPassword123!",
        name: "Retry Owner",
      },
    });
    userIds.push(signUp.user.id);
    const org = await auth.api.createOrganization({
      body: {
        name: `Retry Org ${RUN_ID}`,
        slug: `retry-${RUN_ID}`,
        userId: signUp.user.id,
      },
    });
    if (!org) throw new Error("Failed to create test organization");
    orgIds.push(org.id);
    const [created] = await db
      .insert(agent)
      .values({
        workspaceId: org.id,
        name: "Retry",
        slug: `retry-${RUN_ID}`,
        status: "active",
      })
      .returning();
    if (!created) throw new Error("agent insert failed");
    found = created;
    await db
      .insert(allowedDomain)
      .values({ agentId: found.id, domain: new URL(SITE).host });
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
  });

  /** A conversation whose stream broke after its visitor message was stored. */
  async function seedStoredTurn() {
    const visitorId = `vis_retry${crypto.randomUUID().slice(0, 8)}`;
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: found.workspaceId,
        agentId: found.id,
        visitorId,
        channel: "widget",
      })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("conversation insert failed");
    const [stored] = await db
      .insert(message)
      .values({
        conversationId: conv.id,
        senderType: "visitor",
        content: QUESTION,
      })
      .returning({ id: message.id });
    if (!stored) throw new Error("message insert failed");
    const token = issueVisitorToken(
      {
        workspaceId: found.workspaceId,
        agentId: found.id,
        conversationId: conv.id,
      },
      visitorId,
    );
    const retry = () =>
      appRouter.request(`${ORIGIN}/api/widget/${found.id}/chat/stream`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: SITE,
          "x-visitor-token": token,
        },
        body: JSON.stringify({
          conversationId: conv.id,
          retryOfMessageId: stored.id,
          messages: [{ role: "user", content: QUESTION }],
        }),
      });
    return { conversationId: conv.id, storedId: stored.id, retry };
  }

  it("two concurrent retries make exactly one model call and store one reply", async () => {
    const { conversationId, storedId, retry } = await seedStoredTurn();
    let release!: () => void;
    spy.hold = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = retry();
    const second = retry();
    // One retry generates (held at the model); the other is refused while
    // it runs, without reaching the model.
    const refused = await Promise.race([first, second]);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: "chat.retry_in_flight",
    });
    await vi.waitFor(() => expect(spy.modelCalls).toBe(1));

    release();
    const [a, b] = await Promise.all([first, second]);
    const answered = a === refused ? b : a;
    expect(answered.status).toBe(200);
    expect(answered.headers.get("X-Visitor-Message-Id")).toBe(storedId);
    const answeredText = await answered.text();

    expect(spy.modelCalls).toBe(1);
    const rows = await rowsOf(conversationId);
    expect(rows.filter((m) => m.senderType === "visitor")).toHaveLength(1);
    const replies = rows.filter((m) => m.senderType === "agent");
    expect(replies).toHaveLength(1);
    expect(replies[0]?.metadata).toMatchObject({ replyTo: storedId });
    expect(replies[0]?.content).toBe(AI_TEXT);
    expect(answeredText).toContain(JSON.stringify(AI_TEXT));
    // The claim ends with the turn: the stored message is left as it was.
    expect(rows.find((m) => m.id === storedId)?.metadata).toBeNull();

    // A later retry gets the stored reply, still without a model call.
    const again = await retry();
    expect(again.status).toBe(200);
    expect(await again.text()).toContain(JSON.stringify(AI_TEXT));
    expect(spy.modelCalls).toBe(1);
    expect(await rowsOf(conversationId)).toHaveLength(rows.length);
  }, 30_000);

  it("a retry after a failed generation generates again", async () => {
    const { conversationId, storedId, retry } = await seedStoredTurn();
    spy.hold = Promise.reject(new Error("provider down"));
    spy.hold.catch(() => undefined);

    const failed = await retry();
    expect(failed.status).toBe(500);
    expect(spy.modelCalls).toBe(1);

    // The failed turn released its claim: the next retry answers.
    spy.hold = null;
    const retried = await retry();
    expect(retried.status).toBe(200);
    expect(await retried.text()).toContain(JSON.stringify(AI_TEXT));
    expect(spy.modelCalls).toBe(2);
    const replies = (await rowsOf(conversationId)).filter(
      (m) => m.senderType === "agent",
    );
    expect(replies).toHaveLength(1);
    expect(replies[0]?.metadata).toMatchObject({ replyTo: storedId });
  }, 30_000);
});
