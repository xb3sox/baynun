/**
 * Issue #617: every reply records per-step timing and token cost, and the
 * default pipeline stays within its budget. Fake providers only: a mock
 * model streams, the rewrite answers at once and retrieval is fixed; the
 * last test adds simulated provider delays.
 */
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { eq } from "@workspace/db";
import { agent, organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  checkReplyBudget,
  FAKE_PIPELINE_BUDGET,
  REPLY_STEPS,
} from "../modules/chat/reply-budget";
import { executeGroundedChatTurn } from "../modules/chat/service";

import type { ReplyUsage } from "../modules/chat/reply-budget";
import type { TraceSpanInput } from "../modules/core/contracts";

const spans = vi.hoisted(() => [] as TraceSpanInput[]);
/** Retrieval finds nothing: the turn is refused without a model call. */
const retrieval = vi.hoisted(() => ({ isEmpty: false }));
/** The reply stream breaks after its first delta (an incomplete turn). */
const stream = vi.hoisted(() => ({ breaks: false, isSilent: false }));
/** Simulated provider delays (ms) and the rewrite's answer; null: fixed. */
const fake = vi.hoisted(() => ({
  rewriteMs: 0,
  retrieveMs: 0,
  rewriteText: null as string | null,
  retrieveCalls: 0,
}));

const USAGE = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

/** Rewrites answer at once; replies stream six deltas, 20ms apart. */
function fakeModel() {
  return new MockLanguageModelV4({
    doGenerate: async ({ abortSignal }) => {
      await new Promise<void>((done, fail) => {
        const timer = setTimeout(done, fake.rewriteMs);
        abortSignal?.addEventListener("abort", () => {
          clearTimeout(timer);
          fail(abortSignal.reason as Error);
        });
      });
      return {
        content: [
          { type: "text", text: fake.rewriteText ?? "standalone query" },
        ],
        finishReason: { unified: "stop", raw: undefined },
        usage: USAGE,
        warnings: [],
      };
    },
    doStream: async () => {
      let i = 0;
      return {
        stream: new ReadableStream({
          async pull(controller) {
            await new Promise((r) => setTimeout(r, 20));
            if (i === 0) controller.enqueue({ type: "text-start", id: "t" });
            if (stream.breaks && i === 1) {
              controller.error(new Error("provider stream broke"));
              return;
            }
            if (i < 6 && !stream.isSilent) {
              controller.enqueue({
                type: "text-delta",
                id: "t",
                delta: `w${i++} `,
              });
              return;
            }
            controller.enqueue({ type: "text-end", id: "t" });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: undefined },
              usage: USAGE,
            });
            controller.close();
          },
        }),
      };
    },
  });
}

vi.mock("../modules/ai/provider", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/ai/provider")>();
  return {
    ...actual,
    isChatLive: () => true,
    resolveLanguageModel: () => fakeModel(),
  };
});

vi.mock("../modules/retrieval/retrieval-service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../modules/retrieval/retrieval-service")
    >();
  return {
    ...actual,
    retrieveWorkspaceChunks: async (
      input: Parameters<typeof actual.retrieveWorkspaceChunks>[0],
    ) => {
      fake.retrieveCalls += 1;
      await new Promise((r) => setTimeout(r, fake.retrieveMs));
      input.onEmbeddingUsage?.({ tokens: 8, costUsd: 0.000001 });
      return {
        chunks: retrieval.isEmpty
          ? []
          : [
              {
                chunkId: "chunk-budget",
                score: 0.99,
                denseScore: 0.99,
                content: "We are open from 9am to 5pm, Sunday to Thursday.",
                sourceId: "src-budget",
              },
            ],
        maxDenseScore: retrieval.isEmpty ? 0 : 0.99,
        retrievalMs: 3,
        rerankMs: 1,
        embeddingTokens: 8,
        embeddingCostUsd: 0.000001,
      };
    },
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

const TURNS = 10;

describe("reply budget (fake providers, real Postgres)", () => {
  const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  const orgId = `org_budget_${run}`;
  const agentId = `agt_budget_${run}`;
  let foundAgent: typeof agent.$inferSelect;

  beforeAll(async () => {
    await db.insert(organization).values({
      id: orgId,
      name: `Budget ${run}`,
      slug: `budget-${run}`,
      createdAt: new Date(),
    });
    await db.insert(agent).values({
      id: agentId,
      workspaceId: orgId,
      name: "Budget",
      slug: `budget-${run}`,
      status: "active",
    });
    const [row] = await db.select().from(agent).where(eq(agent.id, agentId));
    if (!row) throw new Error("agent not seeded");
    foundAgent = row;
  });

  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, orgId));
  });

  /** Runs one turn to the end of its stream; a follow-up carries history. */
  async function turn(content: string, isFollowUp = false) {
    const history = isFollowUp
      ? [
          { role: "user" as const, content: "When are you open?" },
          { role: "assistant" as const, content: "From 9am to 5pm." },
        ]
      : [];
    const res = await executeGroundedChatTurn({
      foundAgent,
      workspaceId: orgId,
      visitorId: "vis_budget",
      channel: "playground",
      messages: [...history, { role: "user", content }],
    });
    await res.text().catch(() => undefined);
  }

  /** The chat.budget span of each finished reply (written after the stream). */
  async function budgetSpans(count: number): Promise<ReplyUsage[]> {
    for (let i = 0; i < 100; i++) {
      const found = spans.filter((s) => s.spanName === "chat.budget");
      if (found.length >= count) {
        return found.map((s) => s.output as unknown as ReplyUsage);
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("chat.budget spans not recorded");
  }

  it("records every step of every reply and stays within budget", async () => {
    // A first turn, then follow-ups (each pays for a query rewrite).
    await turn("When are you open?");
    for (let i = 1; i < TURNS; i++) {
      await turn(`And on day ${i}?`, true);
    }
    const replies = await budgetSpans(TURNS);

    for (const reply of replies) {
      expect(Object.keys(reply.steps).sort()).toEqual([...REPLY_STEPS].sort());
      expect(reply.ttftMs).toBeGreaterThan(0);
      expect(reply.steps.generate).toMatchObject({
        promptTokens: expect.any(Number),
        completionTokens: 5,
      });
      expect(reply.steps.generate.costUsd).toBeGreaterThan(0);
      expect(reply.steps.rerank.durationMs).toBe(1);
      expect(reply.steps.checks.durationMs).toBeGreaterThanOrEqual(0);
      expect(reply.costUsd).toBeCloseTo(
        REPLY_STEPS.reduce((sum, step) => sum + reply.steps[step].costUsd, 0),
      );
    }
    // The first turn searches once.
    expect(replies[0]!.steps.retrieve.promptTokens).toBe(8);
    // Follow-ups rewrite the query: its tokens and cost count, and the
    // visitor's own words and the contextual fallback were searched
    // meanwhile (#617), so all three searches count.
    for (const reply of replies.slice(1)) {
      expect(reply.steps.retrieve.promptTokens).toBe(24);
      expect(reply.steps.rewrite.completionTokens).toBe(5);
      expect(reply.steps.rewrite.costUsd).toBeGreaterThan(0);
    }

    const result = checkReplyBudget(replies, FAKE_PIPELINE_BUDGET);
    expect(result.breaches).toEqual([]);
  }, 60_000);

  it("a grounding refusal records its reply budget too", async () => {
    const before = spans.filter((s) => s.spanName === "chat.budget").length;
    retrieval.isEmpty = true;
    try {
      await turn("Do you sell spaceships?");
    } finally {
      retrieval.isEmpty = false;
    }
    const [reply] = (await budgetSpans(before + 1)).slice(before);
    expect(reply!.ttftMs).toBeGreaterThan(0);
    expect(reply!.steps.retrieve.promptTokens).toBe(8);
    expect(reply!.steps.generate.costUsd).toBe(0);
    expect(reply!.costUsd).toBeGreaterThan(0);
  }, 30_000);

  it("a finished reply with no visible text has no time to first token", async () => {
    const before = spans.filter((s) => s.spanName === "chat.budget").length;
    stream.isSilent = true;
    try {
      await turn("When are you open?");
    } finally {
      stream.isSilent = false;
    }
    const [reply] = (await budgetSpans(before + 1)).slice(before);
    expect(reply!.ttftMs).toBeNull();
    expect(
      checkReplyBudget([reply!], FAKE_PIPELINE_BUDGET).isWithinBudget,
    ).toBe(false);
  }, 30_000);

  it("a reply cut short records its reply budget too", async () => {
    const before = spans.filter((s) => s.spanName === "chat.budget").length;
    stream.breaks = true;
    try {
      await turn("When are you open?");
    } finally {
      stream.breaks = false;
    }
    const [reply] = (await budgetSpans(before + 1)).slice(before);
    // The partial sentence was held back: the visitor saw no text.
    expect(reply!.ttftMs).toBeNull();
    expect(reply!.steps.generate.costUsd).toBeGreaterThan(0);
    expect(reply!.steps.retrieve.promptTokens).toBe(8);
  }, 30_000);
  it("overlaps the rewrite with retrieval and skips it when not needed (simulated delays)", async () => {
    // Real providers take hundreds of ms per call (live evals, #617): the
    // rewrite and the search are as slow as each other here.
    const DELAY_MS = 600;
    fake.rewriteMs = DELAY_MS;
    fake.retrieveMs = DELAY_MS;
    const timed = async (content: string, isFollowUp: boolean) => {
      const before = spans.filter((s) => s.spanName === "chat.budget").length;
      const calls = fake.retrieveCalls;
      await turn(content, isFollowUp);
      const [reply] = (await budgetSpans(before + 1)).slice(before);
      return { reply: reply!, searches: fake.retrieveCalls - calls };
    };
    try {
      // A clean first turn: one search, no rewrite.
      const baseline = await timed("When are you open?", false);
      expect(baseline.searches).toBe(1);

      // A self-contained follow-up is searched as typed: no rewrite call.
      const standalone = await timed(
        "How much does a dental cleaning cost",
        true,
      );
      expect(standalone.searches).toBe(1);
      expect(standalone.reply.steps.rewrite.costUsd).toBe(0);
      expect(standalone.reply.ttftMs!).toBeLessThan(
        baseline.reply.ttftMs! + DELAY_MS / 2,
      );

      // A follow-up rewritten to the same words reuses the search that
      // ran during the rewrite: serial would add a whole search.
      fake.rewriteText = "And on Friday?";
      const unchanged = await timed("And on Friday?", true);
      // The visitor's words and the contextual fallback, both meanwhile.
      expect(unchanged.searches).toBe(2);
      expect(unchanged.reply.steps.rewrite.costUsd).toBeGreaterThan(0);
      expect(unchanged.reply.ttftMs!).toBeLessThan(
        baseline.reply.ttftMs! + DELAY_MS / 2,
      );

      // A follow-up rewrite that hangs gives up at 1.2 s (#617) and answers
      // from the contextual search, done meanwhile: no search after it.
      fake.rewriteText = null;
      fake.rewriteMs = 10_000;
      const slow = await timed("And on Friday?", true);
      expect(slow.searches).toBe(2);
      expect(slow.reply.ttftMs!).toBeGreaterThanOrEqual(1150);
      expect(slow.reply.ttftMs!).toBeLessThan(1150 + DELAY_MS);
    } finally {
      fake.rewriteMs = 0;
      fake.retrieveMs = 0;
      fake.rewriteText = null;
    }
  }, 60_000);
});
