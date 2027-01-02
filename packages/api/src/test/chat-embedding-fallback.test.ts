/**
 * Issue #982, through the whole chat turn: with embeddings down the agent
 * answers from its knowledge by full-text search or refuses, and the trace
 * says so. Only the embedder's failure and the chat model are fakes.
 */
import { MockLanguageModelV4 } from "ai/test";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { and, asc, eq } from "@workspace/db";
import {
  agent,
  message,
  messageSource,
  organization,
  unresolvedInquiry,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { DEFAULT_REFUSAL_PHRASE } from "../modules/chat/refusal-guard";
import { executeGroundedChatTurn } from "../modules/chat/service";
import { EmbeddingProviderError } from "../modules/core/contracts";
import { ingestInlineKnowledgeSource } from "../modules/knowledge/indexer";

import type { TraceSpanInput } from "../modules/core/contracts";

const spans = vi.hoisted(() => [] as TraceSpanInput[]);
const fake = vi.hoisted(() => ({
  embeddingError: null as Error | null,
  /** The first message's reworded question; `rewordedDown` fails only it. */
  reworded: "",
  rewordedDown: false,
  embeddingCalls: 0,
  modelCalls: 0,
  reply: "",
}));

vi.mock("../modules/knowledge/embeddings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/knowledge/embeddings")>();
  return {
    ...actual,
    createDefaultEmbeddingProvider: () => {
      const offline = actual.createDeterministicEmbeddingProvider();
      return {
        ...offline,
        generateEmbeddings: (
          input: Parameters<typeof offline.generateEmbeddings>[0],
        ) => {
          fake.embeddingCalls += 1;
          const error =
            fake.rewordedDown && input.texts.includes(fake.reworded)
              ? outage()
              : fake.embeddingError;
          return error
            ? Promise.reject(error)
            : offline.generateEmbeddings(input);
        },
      };
    },
  };
});

vi.mock("../modules/ai/provider", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/ai/provider")>();
  return {
    ...actual,
    isChatLive: () => true,
    resolveLanguageModel: () =>
      new MockLanguageModelV4({
        // The query rewrite.
        doGenerate: async () => ({
          content: [{ type: "text", text: fake.reworded }],
          finishReason: { unified: "stop", raw: undefined },
          usage: {
            inputTokens: {
              total: 1,
              noCache: 1,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
          warnings: [],
        }),
        doStream: async () => {
          fake.modelCalls += 1;
          return {
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({ type: "text-start", id: "t" });
                controller.enqueue({
                  type: "text-delta",
                  id: "t",
                  delta: fake.reply,
                });
                controller.enqueue({ type: "text-end", id: "t" });
                controller.enqueue({
                  type: "finish",
                  finishReason: { unified: "stop", raw: undefined },
                  usage: {
                    inputTokens: {
                      total: 10,
                      noCache: 10,
                      cacheRead: undefined,
                      cacheWrite: undefined,
                    },
                    outputTokens: { total: 5, text: 5, reasoning: undefined },
                  },
                });
                controller.close();
              },
            }),
          };
        },
      }),
  };
});

vi.mock("../modules/core/adapters/trace-adapter", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../modules/core/adapters/trace-adapter")
    >();
  return {
    ...actual,
    createTraceProvider: () => ({
      recordSpan: async (span: TraceSpanInput) => {
        spans.push(span);
      },
      recordFeedback: async () => undefined,
    }),
  };
});

function outage() {
  return new EmbeddingProviderError("down", {
    reason: "unavailable",
    statusCode: 503,
  });
}

describe("a chat turn while embeddings are down (#982)", () => {
  const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  const orgId = `org_down_${run}`;
  const agentId = `agt_down_${run}`;
  let foundAgent: typeof agent.$inferSelect;

  beforeAll(async () => {
    await db.insert(organization).values({
      id: orgId,
      name: `Down ${run}`,
      slug: `down-${run}`,
      createdAt: new Date(),
    });
    await db.insert(agent).values({
      id: agentId,
      workspaceId: orgId,
      name: "Down",
      slug: `down-${run}`,
      status: "active",
    });
    const { outcome } = await ingestInlineKnowledgeSource({
      workspaceId: orgId,
      agentId,
      type: "text",
      name: "handbook.txt",
      contentType: "text/plain",
      content:
        "Annual plans qualify for a full refund within a 30-day window after purchase.",
    });
    if (outcome.status !== "ready") throw new Error("source not ready");
    const [row] = await db.select().from(agent).where(eq(agent.id, agentId));
    if (!row) throw new Error("agent not seeded");
    // Released: a test chat before that never counts as a knowledge gap.
    foundAgent = { ...row, currentReleaseId: `rel_down_${run}` };
  });

  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, orgId));
  });

  beforeEach(() => {
    spans.length = 0;
    fake.embeddingError = null;
    fake.reworded = "";
    fake.rewordedDown = false;
    fake.embeddingCalls = 0;
    fake.modelCalls = 0;
    fake.reply = "You have a 30-day window [1].";
  });

  async function turn(content: string) {
    const res = await executeGroundedChatTurn({
      foundAgent,
      workspaceId: orgId,
      visitorId: `vis_${run}`,
      channel: "playground",
      messages: [{ role: "user", content }],
    });
    const text = await res.text();
    const conversationId = res.headers.get("X-Conversation-Id") ?? "";
    const reply = await vi.waitFor(async () => {
      const rows = await db
        .select()
        .from(message)
        .where(eq(message.conversationId, conversationId))
        .orderBy(asc(message.createdAt));
      const found = rows.find((row) => row.senderType === "agent");
      if (!found) throw new Error("reply not stored yet");
      return found;
    });
    const span = spans.find((s) => s.spanName === "vector.retrieve");
    return { text, reply, retrieved: span?.output };
  }

  it("answers from the knowledge base, cites it and marks the trace", async () => {
    fake.embeddingError = outage();
    const { text, reply, retrieved } = await turn(
      "What is the refund window for annual plans?",
    );
    expect(text).toContain("30-day window");
    expect(reply.isRefusal).toBe(false);
    expect(retrieved).toMatchObject({
      matchesCount: 1,
      maxDenseScore: 0,
      embeddingCostUsd: 0,
      degraded: "unavailable",
    });
    const cited = await db
      .select()
      .from(messageSource)
      .where(eq(messageSource.messageId, reply.id));
    expect(cited).toHaveLength(1);
    expect(cited[0]?.similarityScore).toBeCloseTo(0.25);
  });

  it("refuses without a model call when no source is strong enough", async () => {
    fake.embeddingError = outage();
    const { reply, retrieved } = await turn(
      "What is the refund window for annual Disney passes?",
    );
    expect(reply.isRefusal).toBe(true);
    expect(fake.modelCalls).toBe(0);
    expect(retrieved).toMatchObject({
      matchesCount: 0,
      degraded: "unavailable",
    });
  });

  const gap = (question: string) =>
    db
      .select()
      .from(unresolvedInquiry)
      .where(
        and(
          eq(unresolvedInquiry.agentId, agentId),
          eq(unresolvedInquiry.sampleQuestion, question),
        ),
      );
  const resolveGaps = () =>
    db
      .update(unresolvedInquiry)
      .set({ status: "resolved" })
      .where(eq(unresolvedInquiry.agentId, agentId));

  it.each([
    ["no source is strong enough", "Do annual plans include Disney passes?"],
    ["the model refuses", "Do annual plans qualify for a full refund?"],
  ])(
    "leaves a resolved knowledge gap alone when %s",
    async (_case, question) => {
      fake.reply = DEFAULT_REFUSAL_PHRASE;
      await turn(question);
      expect(await gap(question)).toMatchObject([
        { status: "open", occurrenceCount: 1 },
      ]);
      await resolveGaps();

      fake.embeddingError = outage();
      const { reply } = await turn(question);
      expect(reply.isRefusal).toBe(true);
      expect(reply.metadata).toMatchObject({ degraded: "unavailable" });
      expect(await gap(question)).toMatchObject([
        { status: "resolved", occurrenceCount: 1 },
      ]);

      // With embeddings back the same refusal is a real gap again.
      fake.embeddingError = null;
      const normal = await turn(question);
      expect(normal.reply.isRefusal).toBe(true);
      expect(normal.reply.metadata).not.toHaveProperty("degraded");
      expect(await gap(question)).toMatchObject([
        { status: "open", occurrenceCount: 2 },
      ]);
    },
  );

  describe("when only the reworded question loses its embedding", () => {
    it.each([
      [
        "no source is strong enough",
        "moneyyyyy baaaack yearlyyyyy pleeeease",
        "What is the refund window for yearly plans?",
        0,
      ],
      [
        "the model refuses",
        "moneyyyyy baaaack annuaaaal pleeeease",
        "What is the refund window for annual plans?",
        1,
      ],
    ])(
      "leaves a resolved knowledge gap alone and marks the refusal: %s",
      async (_case, question, reworded, modelCalls) => {
        fake.reworded = reworded;
        fake.reply = DEFAULT_REFUSAL_PHRASE;
        const normal = await turn(question);
        expect(normal.reply.metadata).not.toHaveProperty("degraded");
        expect(await gap(question)).toMatchObject([
          { status: "open", occurrenceCount: 1 },
        ]);
        await resolveGaps();

        spans.length = 0;
        fake.modelCalls = 0;
        fake.rewordedDown = true;
        const { reply, retrieved } = await turn(question);
        expect(reply.isRefusal).toBe(true);
        expect(fake.modelCalls).toBe(modelCalls);
        expect(await gap(question)).toMatchObject([
          { status: "resolved", occurrenceCount: 1 },
        ]);
        expect(reply.metadata).toMatchObject({ degraded: "unavailable" });
        expect(retrieved).toMatchObject({ degraded: "unavailable" });
      },
    );

    it("marks an answer", async () => {
      fake.reworded = "What is the refund window for annual plans?";
      fake.rewordedDown = true;
      const { reply, retrieved } = await turn(
        "moneyyyyy baaaack annuaaaal pleeeease",
      );
      expect(reply.isRefusal).toBe(false);
      expect(reply.metadata).toMatchObject({ degraded: "unavailable" });
      expect(retrieved).toMatchObject({
        matchesCount: 1,
        degraded: "unavailable",
      });
    });
  });

  it("does not wait for the provider again to build a clarifying question", async () => {
    await turn("What are the prices?");
    expect(fake.embeddingCalls).toBe(2);
    fake.embeddingCalls = 0;
    fake.embeddingError = outage();
    await turn("What are the prices?");
    expect(fake.embeddingCalls).toBe(1);
  });

  it("is back to normal once embeddings are", async () => {
    const { reply, retrieved } = await turn(
      "What is the refund window for annual plans?",
    );
    expect(reply.isRefusal).toBe(false);
    expect(retrieved).not.toHaveProperty("degraded");
    expect(Number(retrieved?.maxDenseScore)).toBeGreaterThan(0.25);
  });

  it("still fails the turn on a misconfigured provider", async () => {
    fake.embeddingError = new EmbeddingProviderError("bad key");
    await expect(
      turn("What is the refund window for annual plans?"),
    ).rejects.toThrow("bad key");
  });
});
