/**
 * Issue #622: one clarifying question instead of a refusal. Runs the real
 * chat turn against a mock model and a mocked retrieval: loosely related
 * sources reach the model, which may ask once ([[CLARIFY]]); the next turn
 * may not ask again, an out-of-scope message is refused without a model
 * call, and the agent's setting (on by default) turns it all off.
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { and, asc, eq, inArray } from "@workspace/db";
import {
  agent,
  allowedDomain,
  conversation,
  message,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { issueVisitorToken } from "../modules/widget/visitor-token";

const QUESTION = "تقصد تنظيف الأسنان ولا التبييض؟";

/** What the mock model and retrieval return; set per test. */
const state = {
  reply: `${QUESTION}\n[[CLARIFY]]`,
  /** Dense score of the one retrieved chunk; null: nothing retrieved. */
  score: 0.15 as number | null,
  /**
   * Headed sources (issue #926): what the visitor's own words find, and
   * what any other query (the topic lookup) finds.
   */
  headed: { own: [] as HeadedChunk[], topic: [] as HeadedChunk[] },
};

interface HeadedChunk {
  chunkId: string;
  score: number;
  denseScore: number;
  content: string;
  heading: string;
  sourceId: string;
}

function headed(id: string, heading: string, content: string, score = 0.9) {
  return {
    chunkId: id,
    score,
    denseScore: score,
    content,
    heading,
    sourceId: "src-fake",
  };
}

/** The last visitor message sent, to tell its search from the topic's. */
let lastSent = "";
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
    retrieveWorkspaceChunks: async ({ query }: { query: string }) =>
      state.headed.own.length > 0 || state.headed.topic.length > 0
        ? {
            chunks: query === lastSent ? state.headed.own : state.headed.topic,
            maxDenseScore: 0.9,
            retrievalMs: 1,
          }
        : state.score === null
          ? { chunks: [], maxDenseScore: 0, retrievalMs: 1 }
          : {
              chunks: [
                {
                  chunkId: "chunk-fake",
                  score: state.score,
                  denseScore: state.score,
                  content: "تنظيف الأسنان 200 ريال، التبييض 800 ريال.",
                  sourceId: "src-fake",
                },
              ],
              maxDenseScore: state.score,
              retrievalMs: 1,
            },
  };
});

const ORIGIN = "http://localhost:3000";
const SITE = "https://clinic.clarify-example.com";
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

describe("clarifying questions (issue #622)", () => {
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
    lastSent = text;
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

  async function setClarify(on: boolean) {
    await db
      .update(agent)
      .set({ clarifyingQuestions: on })
      .where(eq(agent.id, found.id));
  }

  beforeAll(async () => {
    const [org] = await db
      .insert(organization)
      .values({
        id: `org_clarify_${RUN_ID}`,
        name: `Clarify Org ${RUN_ID}`,
        slug: `clarify-${RUN_ID}`,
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
        name: "Clarify",
        slug: `clarify-${RUN_ID}`,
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

  it("is on for a new agent", () => {
    expect(found.clarifyingQuestions).toBe(true);
  });

  it("asks once on loosely related sources, then never twice in a row", async () => {
    await setClarify(true);
    state.score = 0.15;
    state.reply = `${QUESTION}\n[[CLARIFY]]`;
    const conv = await newConversation(`vis_cl_once${RUN_ID}`);

    const calls = systemPrompts.length;
    const body = await sendTurn(conv, "abi a3rf el si3r");
    expect(systemPrompts.length).toBe(calls + 1);
    expect(systemPrompts.at(-1)).toContain("[[CLARIFY]]");
    expect(systemPrompts.at(-1)).toContain("loosely related");
    expect(body).toContain(QUESTION);
    expect(body).not.toContain("CLARIFY");

    let replies = await agentReplies(conv.id);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.content).toBe(QUESTION);
    expect(replies[0]?.isRefusal).toBe(false);
    expect(replies[0]?.metadata).toMatchObject({ clarify: true });

    // The answer is still unclear: no second question, the guard refuses.
    await sendTurn(conv, "hmm");
    expect(systemPrompts.length).toBe(calls + 1);
    replies = await agentReplies(conv.id);
    expect(replies).toHaveLength(2);
    expect(replies[1]?.isRefusal).toBe(true);
    expect(replies[1]?.metadata).not.toHaveProperty("clarify");
  });

  it("tells the model not to ask again on a grounded turn after a question", async () => {
    await setClarify(true);
    state.score = 0.15;
    state.reply = `${QUESTION}\n[[CLARIFY]]`;
    const conv = await newConversation(`vis_cl_spent${RUN_ID}`);
    await sendTurn(conv, "kam el si3r");

    state.score = 0.9;
    // A model that asks a second question anyway is refused in code: the
    // question never streams and is never stored.
    const body = await sendTurn(conv, "التنظيف");
    expect(systemPrompts.at(-1)).toMatch(/do not ask another/i);
    expect(systemPrompts.at(-1)).not.toContain("[[CLARIFY]]");
    expect(body).not.toContain(QUESTION);
    const replies = await agentReplies(conv.id);
    expect(replies).toHaveLength(2);
    expect(replies[1]?.isRefusal).toBe(true);
    expect(replies[1]?.content).not.toContain(QUESTION);
    expect(replies[1]?.metadata).not.toHaveProperty("clarify");
  });

  it("answers on a grounded turn after a question", async () => {
    await setClarify(true);
    state.score = 0.15;
    state.reply = `${QUESTION}\n[[CLARIFY]]`;
    const conv = await newConversation(`vis_cl_answer${RUN_ID}`);
    await sendTurn(conv, "kam el si3r");

    state.score = 0.9;
    state.reply = "التنظيف 200 ريال.";
    const body = await sendTurn(conv, "التنظيف");
    expect(body).toContain("200");
    const replies = await agentReplies(conv.id);
    expect(replies).toHaveLength(2);
    expect(replies[1]?.isRefusal).toBe(false);
    expect(replies[1]?.content).toContain("200");
  });

  it("never answers from loosely related sources: the reply becomes the refusal", async () => {
    await setClarify(true);
    state.score = 0.15;
    state.reply = "التبييض 800 ريال [1].";
    const conv = await newConversation(`vis_cl_weak${RUN_ID}`);
    const body = await sendTurn(conv, "kam el si3r");
    expect(body).not.toContain("800");
    const replies = await agentReplies(conv.id);
    expect(replies[0]?.isRefusal).toBe(true);
    expect(replies[0]?.content).not.toContain("800");
    expect(replies[0]?.metadata).not.toHaveProperty("clarify");
  });

  it("a handoff from loosely related sources tells the visitor a teammate takes over", async () => {
    await setClarify(true);
    state.score = 0.15;
    state.reply = "التبييض 800 ريال [1].\n[[ESCALATE]]";
    const conv = await newConversation(`vis_cl_handoff${RUN_ID}`);
    const body = await sendTurn(conv, "kam el si3r");
    // The handoff commits, so the reply says so; the model's prose never shows.
    expect(body).not.toContain("800");
    expect(body).toMatch(/teammate|فريقنا/);
    const replies = await agentReplies(conv.id);
    expect(replies[0]?.isRefusal).toBe(false);
    expect(replies[0]?.content).toMatch(/teammate|فريقنا/);
    expect(replies[0]?.metadata).not.toHaveProperty("clarify");
    const [row] = await db
      .select({ status: conversation.status })
      .from(conversation)
      .where(eq(conversation.id, conv.id));
    // Built-in handoff: AI paused, waiting for staff.
    expect(row?.status).toBe("waiting");
  });

  it("refuses a clearly out-of-scope message without a model call", async () => {
    await setClarify(true);
    state.score = null;
    const conv = await newConversation(`vis_cl_oos${RUN_ID}`);
    const calls = systemPrompts.length;
    await sendTurn(conv, "who won the football match?");
    expect(systemPrompts.length).toBe(calls);
    const replies = await agentReplies(conv.id);
    expect(replies[0]?.isRefusal).toBe(true);
  });

  // Issue #926: "how much?" embeds too vaguely to retrieve anything; the
  // customer gets a clarifying question, not the pre-model refusal.
  for (const [lang, text, question] of [
    ["ar", "كم السعر؟", "تقصد سعر أي خدمة؟"],
    ["en", "what are your prices?", "Which service do you mean?"],
  ] as const) {
    it(`asks on an underspecified message with no source (${lang})`, async () => {
      await setClarify(true);
      state.score = null;
      state.reply = `${question}\n[[CLARIFY]]`;
      const conv = await newConversation(`vis_cl_under_${lang}${RUN_ID}`);
      const calls = systemPrompts.length;
      const body = await sendTurn(conv, text);
      expect(systemPrompts.length).toBe(calls + 1);
      expect(systemPrompts.at(-1)).toContain("<context> has nothing");
      expect(body).toContain(question);
      const replies = await agentReplies(conv.id);
      expect(replies[0]?.content).toBe(question);
      expect(replies[0]?.isRefusal).toBe(false);
      expect(replies[0]?.metadata).toMatchObject({ clarify: true });
    });

    it(`never answers an underspecified message with no source (${lang})`, async () => {
      await setClarify(true);
      state.score = null;
      state.reply = "التنظيف 200 ريال.";
      const conv = await newConversation(`vis_cl_under_ans_${lang}${RUN_ID}`);
      const body = await sendTurn(conv, text);
      expect(body).not.toContain("200");
      const replies = await agentReplies(conv.id);
      expect(replies[0]?.isRefusal).toBe(true);
    });
  }

  for (const [lang, first, text] of [
    ["ar", "كم سعر تنظيف الأسنان؟", "كم السعر؟"],
    ["en", "How much is teeth cleaning?", "what are your prices?"],
  ] as const) {
    it(`refuses an underspecified follow-up with no source, no model call (${lang})`, async () => {
      await setClarify(true);
      // A grounded first turn, answered and stored.
      state.score = 0.9;
      state.reply = "التنظيف 200 ريال.";
      const conv = await newConversation(`vis_cl_follow_${lang}${RUN_ID}`);
      await sendTurn(conv, first);
      // The widget sends only the latest message: the stored history says
      // this is not a first message.
      state.score = null;
      const calls = systemPrompts.length;
      await sendTurn(conv, text);
      expect(systemPrompts.length).toBe(calls);
      const replies = await agentReplies(conv.id);
      expect(replies).toHaveLength(2);
      expect(replies[1]?.isRefusal).toBe(true);
    });
  }

  describe("the server's own clarifying question (#926)", () => {
    const CLINIC = headed("c1", "أسعار العيادة", "الكشف 150 ريالاً.");
    const RESTAURANT = headed("c2", "قائمة المطعم", "الهامور 95 ريالاً.");
    const AR = "تقصد أسعار العيادة ولا قائمة المطعم؟";

    afterEach(() => {
      state.headed = { own: [], topic: [] };
    });

    it("asks which one without the model when several sources hold the topic (ar)", async () => {
      await setClarify(true);
      state.headed = { own: [CLINIC, RESTAURANT], topic: [] };
      state.reply = "الكشف 150 ريالاً.";
      const conv = await newConversation(`vis_cl_fixed_ar${RUN_ID}`);
      const calls = systemPrompts.length;
      const body = await sendTurn(conv, "كم السعر؟");
      expect(systemPrompts.length).toBe(calls);
      expect(body).toContain(AR);
      const replies = await agentReplies(conv.id);
      expect(replies[0]?.content).toBe(AR);
      expect(replies[0]?.content).not.toMatch(/\d|ريال/);
      expect(replies[0]?.isRefusal).toBe(false);
      expect(replies[0]?.metadata).toMatchObject({ clarify: true });

      // Never twice in a row: a still-unclear answer is refused.
      state.headed = { own: [], topic: [] };
      state.score = null;
      await sendTurn(conv, "hmm");
      expect(systemPrompts.length).toBe(calls);
      const after = await agentReplies(conv.id);
      expect(after[1]?.isRefusal).toBe(true);
    });

    it("looks the topic up when the message alone finds nothing (en)", async () => {
      await setClarify(true);
      state.headed = {
        own: [],
        topic: [
          headed("e1", "Clinic prices", "Check-up 150 SAR."),
          headed("e2", "Restaurant menu", "Grilled fish 95 SAR."),
        ],
      };
      const conv = await newConversation(`vis_cl_fixed_en${RUN_ID}`);
      const calls = systemPrompts.length;
      const body = await sendTurn(conv, "what are your prices?");
      expect(systemPrompts.length).toBe(calls);
      expect(body).toContain("Do you mean Clinic prices or Restaurant menu?");
      const replies = await agentReplies(conv.id);
      expect(replies[0]?.content).not.toMatch(/\d|SAR/);
    });

    it("leaves a single fitting source to the model", async () => {
      await setClarify(true);
      state.headed = { own: [CLINIC], topic: [CLINIC] };
      state.reply = "الكشف 150 ريالاً [1].";
      const conv = await newConversation(`vis_cl_fixed_one${RUN_ID}`);
      const calls = systemPrompts.length;
      const body = await sendTurn(conv, "كم السعر؟");
      expect(systemPrompts.length).toBe(calls + 1);
      expect(body).toContain("150");
    });

    it("never asks on a clear question, even with several sources", async () => {
      await setClarify(true);
      state.headed = { own: [CLINIC, RESTAURANT], topic: [] };
      state.reply = "الكشف 150 ريالاً [1].";
      const conv = await newConversation(`vis_cl_fixed_clear${RUN_ID}`);
      const calls = systemPrompts.length;
      await sendTurn(conv, "كم سعر الكشف في العيادة؟");
      expect(systemPrompts.length).toBe(calls + 1);
    });

    it("is off with the agent's setting", async () => {
      await setClarify(false);
      state.headed = { own: [CLINIC, RESTAURANT], topic: [] };
      state.reply = "الكشف 150 ريالاً [1].";
      const conv = await newConversation(`vis_cl_fixed_off${RUN_ID}`);
      const body = await sendTurn(conv, "كم السعر؟");
      expect(body).not.toContain(AR);
      await setClarify(true);
    });
  });

  it("keeps a booking request with no source free to book, not told to ask (#926)", async () => {
    await setClarify(true);
    state.score = null;
    state.reply = "Sure, what day suits you?";
    const conv = await newConversation(`vis_cl_book${RUN_ID}`);
    const calls = systemPrompts.length;
    await sendTurn(conv, "I want to book");
    expect(systemPrompts.length).toBe(calls + 1);
    expect(systemPrompts.at(-1)).not.toContain("<context> has nothing");
  });

  for (const [lang, text] of [
    ["ar", "كم سعر زراعة الشعر عندكم؟"],
    ["en", "How much is a hair transplant at your clinic?"],
  ] as const) {
    it(`still refuses a clear question with no source, no model call (${lang})`, async () => {
      await setClarify(true);
      state.score = null;
      const conv = await newConversation(`vis_cl_clear_${lang}${RUN_ID}`);
      const calls = systemPrompts.length;
      await sendTurn(conv, text);
      expect(systemPrompts.length).toBe(calls);
      expect((await agentReplies(conv.id))[0]?.isRefusal).toBe(true);
    });
  }

  it("setting off: loosely related sources are refused, no clarify rule", async () => {
    await setClarify(false);
    state.score = 0.15;
    const weak = await newConversation(`vis_cl_off${RUN_ID}`);
    const calls = systemPrompts.length;
    await sendTurn(weak, "abi a3rf el si3r");
    expect(systemPrompts.length).toBe(calls);
    expect((await agentReplies(weak.id))[0]?.isRefusal).toBe(true);

    state.score = 0.9;
    state.reply = "التنظيف 200 ريال.";
    const clear = await newConversation(`vis_cl_off_clear${RUN_ID}`);
    await sendTurn(clear, "كم سعر تنظيف الأسنان؟");
    expect(systemPrompts.at(-1)).not.toContain("CLARIFY");
    await setClarify(true);
  });
});
