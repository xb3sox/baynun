/**
 * Issues #1250 and #1256: what the code answers without the model. A refusal
 * is in the customer's language, and a bare thank-you is never refused.
 * Mock model and mocked retrieval, as in chat-clarify.test.ts.
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { and, asc, eq, inArray } from "@workspace/db";
import {
  agent,
  agentVersion,
  allowedDomain,
  conversation,
  message,
  organization,
  unresolvedInquiry,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { DEFAULT_REFUSAL_PHRASE } from "../modules/chat/refusal-guard";
import { issueVisitorToken } from "../modules/widget/visitor-token";

/** What the mock model and retrieval return; set per test. */
const state = {
  reply: "",
  /** Dense score of the one retrieved chunk; null: nothing retrieved. */
  score: 0.15 as number | null,
};

/** The system prompt of every model call, newest last. */
const systemPrompts: string[] = [];

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () =>
      actual.createVercelModelGateway(
        () =>
          new MockLanguageModelV4({
            doStream: async ({ prompt }) => {
              systemPrompts.push(
                prompt
                  .filter((m) => m.role === "system")
                  .map((m) => m.content)
                  .join("\n"),
              );
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "text-start" as const, id: "t1" },
                    {
                      type: "text-delta" as const,
                      id: "t1",
                      delta: state.reply,
                    },
                    { type: "text-end" as const, id: "t1" },
                    {
                      type: "finish" as const,
                      finishReason: {
                        unified: "stop" as const,
                        raw: undefined,
                      },
                      usage: {
                        inputTokens: {
                          total: 10,
                          noCache: 10,
                          cacheRead: undefined,
                          cacheWrite: undefined,
                        },
                        outputTokens: {
                          total: 5,
                          text: 5,
                          reasoning: undefined,
                        },
                      },
                    },
                  ],
                }),
              };
            },
          }),
      ),
  };
});

vi.mock("../modules/retrieval/retrieval-service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../modules/retrieval/retrieval-service")
    >();
  return {
    ...actual,
    retrieveWorkspaceChunks: async () =>
      state.score === null
        ? { chunks: [], maxDenseScore: 0, retrievalMs: 1 }
        : {
            chunks: [
              {
                chunkId: "chunk-fake",
                score: state.score,
                denseScore: state.score,
                content: "Delivery costs 25 riyals.",
                sourceId: "src-fake",
              },
            ],
            maxDenseScore: state.score,
            retrievalMs: 1,
          },
  };
});

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.fixed-example.com";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];

async function agentReplies(conversationId: string) {
  return db
    .select({
      content: message.content,
      isRefusal: message.isRefusal,
      metadata: message.metadata,
    })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "agent"),
      ),
    )
    .orderBy(asc(message.createdAt), asc(message.id));
}

async function inquiries(conversationId: string) {
  return db
    .select({ question: unresolvedInquiry.sampleQuestion })
    .from(unresolvedInquiry)
    .where(eq(unresolvedInquiry.lastConversationId, conversationId));
}

describe("fixed replies (issues #1250, #1256)", () => {
  let found: typeof agent.$inferSelect;
  let orgId = "";

  async function newConversation(visitorId: string) {
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: orgId,
        agentId: found.id,
        visitorId,
        channel: "widget",
      })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("conversation insert failed");
    const token = issueVisitorToken(
      { workspaceId: orgId, agentId: found.id, conversationId: conv.id },
      visitorId,
    );
    return { id: conv.id, token };
  }

  async function sendTurn(conv: { id: string; token: string }, text: string) {
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${found.id}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: SITE,
          "x-visitor-token": conv.token,
        },
        body: JSON.stringify({
          conversationId: conv.id,
          messages: [{ role: "user", content: text }],
        }),
      },
    );
    expect(res.status).toBe(200);
    return res.text();
  }

  beforeAll(async () => {
    const [org] = await db
      .insert(organization)
      .values({
        id: `org_fixed_${RUN_ID}`,
        name: `Fixed Org ${RUN_ID}`,
        slug: `fixed-${RUN_ID}`,
        createdAt: new Date(),
      })
      .returning({ id: organization.id });
    if (!org) throw new Error("organization insert failed");
    orgIds.push(org.id);
    orgId = org.id;
    const [created] = await db
      .insert(agent)
      .values({
        workspaceId: org.id,
        name: "Fixed",
        slug: `fixed-${RUN_ID}`,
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
  }, 30_000);

  const AR_PHRASE = "معذرة، لا أعرف ذلك. اتصل بالمحل.";

  async function setPhrase(refusalPhrase: string) {
    await db
      .insert(agentVersion)
      .values({
        agentId: found.id,
        versionNumber: 1,
        systemPrompt: "Answer from the sources.",
        refusalPhrase,
      })
      .onConflictDoNothing();
    await db
      .update(agentVersion)
      .set({ refusalPhrase })
      .where(eq(agentVersion.agentId, found.id));
  }

  it.each([
    ["en", AR_PHRASE, "Do you ship to London?", DEFAULT_REFUSAL_PHRASE],
    ["ar", AR_PHRASE, "هل توصلون إلى لندن؟", AR_PHRASE],
    [
      "ar-on-en",
      DEFAULT_REFUSAL_PHRASE,
      "هل توصلون إلى لندن؟",
      "عذرًا، لم أجد معلومة موثّقة عن ذلك في المصادر المتاحة.",
    ],
  ])(
    "refuses in the customer's language (%s)",
    async (name, phrase, question, expected) => {
      await setPhrase(phrase);
      state.score = null;
      const conv = await newConversation(`vis_fx_${name}${RUN_ID}`);
      const calls = systemPrompts.length;
      await sendTurn(conv, question);
      expect(systemPrompts.length).toBe(calls);
      const [reply] = await agentReplies(conv.id);
      expect(reply?.content).toBe(expected);
      expect(reply?.isRefusal).toBe(true);
      expect(await inquiries(conv.id)).toEqual([{ question }]);
    },
  );

  it.each([
    ["شكرًا", "العفو"],
    ["شكرا", "العفو"],
    ["thanks!", "You're welcome"],
    ["thx", "You're welcome"],
    ["shukran", "العفو"],
  ])(
    "answers %s politely, first and later in a chat",
    async (thanks, reply) => {
      await setPhrase(AR_PHRASE);
      state.score = null;
      state.reply = AR_PHRASE;
      const conv = await newConversation(
        `vis_fx_${crypto.randomUUID().slice(0, 8)}`,
      );
      await sendTurn(conv, thanks);
      await sendTurn(conv, "Do you fix cars?");
      await sendTurn(conv, thanks);
      // Sources alone would let the model refuse it: still the fixed reply.
      state.score = 0.9;
      await sendTurn(conv, thanks);
      const replies = await agentReplies(conv.id);
      expect(replies.map((r) => r.isRefusal)).toEqual([
        false,
        true,
        false,
        false,
      ]);
      for (const i of [0, 2, 3]) expect(replies[i]?.content).toContain(reply);
      expect(replies[0]?.metadata).not.toHaveProperty("clarify");
      expect(await inquiries(conv.id)).toEqual([
        { question: "Do you fix cars?" },
      ]);
    },
  );

  it("replaces an answer from weak sources in the customer's language", async () => {
    await setPhrase(AR_PHRASE);
    state.score = 0.15;
    state.reply = "Delivery costs 25 riyals [1].";
    const conv = await newConversation(`vis_fx_weak${RUN_ID}`);
    await sendTurn(conv, "Do you deliver on Fridays?");
    const [reply] = await agentReplies(conv.id);
    expect(reply?.content).toBe(DEFAULT_REFUSAL_PHRASE);
    expect(reply?.isRefusal).toBe(true);
  });
});
