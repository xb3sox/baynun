/**
 * Issue #616: the chat rewrites a first message with Arabizi, dialect,
 * typos or several questions before retrieval, retrieves for each query
 * (the original first) and meters the rewrite; a clean first message makes
 * no model call. No real provider: mock models only.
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

import { and, eq } from "@workspace/db";
import { agent, aiCostEvent, organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { executeGroundedChatTurn } from "../modules/chat/service";

const spy = vi.hoisted(() => ({
  /** Queries retrieval was asked for, in call order. */
  queries: [] as string[],
  /** Prompts the rewrite model (doGenerate) received. */
  rewritePrompts: [] as string[],
  /** Searches for these queries score below the grounding bar (#617). */
  weakQueries: new Set<string>(),
  /** How long the rewrite model takes (simulated provider latency). */
  rewriteDelayMs: 0,
}));

const REWRITE_TEXT = "ما هي أوقات دوام العيادة؟";
const FOLLOW_UP_TEXT = "standalone follow-up";

vi.mock("../modules/ai/provider", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/ai/provider")>();
  const usage = {
    inputTokens: {
      total: 40,
      noCache: 40,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: { total: 12, text: 12, reasoning: undefined },
  };
  return {
    ...actual,
    isChatLive: () => true,
    resolveLanguageModel: () =>
      new MockLanguageModelV4({
        doGenerate: async ({ prompt, abortSignal }) => {
          const text = JSON.stringify(prompt);
          spy.rewritePrompts.push(text);
          if (spy.rewriteDelayMs > 0) {
            await new Promise<void>((done, fail) => {
              const timer = setTimeout(done, spy.rewriteDelayMs);
              abortSignal?.addEventListener("abort", () => {
                clearTimeout(timer);
                fail(abortSignal.reason as Error);
              });
            });
          }
          return {
            content: [
              {
                type: "text",
                text: text.includes("Follow-up:")
                  ? FOLLOW_UP_TEXT
                  : REWRITE_TEXT,
              },
            ],
            finishReason: { unified: "stop", raw: undefined },
            usage,
            warnings: [],
          };
        },
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "text-start", id: "t" });
              controller.enqueue({
                type: "text-delta",
                id: "t",
                delta: "We are open 9am to 5pm.",
              });
              controller.enqueue({ type: "text-end", id: "t" });
              controller.enqueue({
                type: "finish",
                finishReason: { unified: "stop", raw: undefined },
                usage,
              });
              controller.close();
            },
          }),
        }),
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
    retrieveWorkspaceChunks: async (input: { query: string }) => {
      spy.queries.push(input.query);
      const id = `chunk-${spy.queries.length}`;
      const score = spy.weakQueries.has(input.query) ? 0.05 : 0.9;
      return {
        chunks: [
          {
            chunkId: id,
            score,
            denseScore: score,
            content: `We are open from 9am to 5pm (${id}).`,
            sourceId: "src-rewrite",
          },
        ],
        maxDenseScore: score,
        retrievalMs: 1,
      };
    },
  };
});

async function drain(res: Response): Promise<void> {
  const reader = res.body!.getReader();
  for (;;) {
    const { done } = await reader.read();
    if (done) return;
  }
}

describe("first-turn query rewrite in the chat (issue #616)", () => {
  const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  const orgId = `org_rw_${run}`;
  const agentId = `agt_rw_${run}`;
  let foundAgent: typeof agent.$inferSelect;

  beforeAll(async () => {
    await db.insert(organization).values({
      id: orgId,
      name: `Rewrite ${run}`,
      slug: `rewrite-${run}`,
      createdAt: new Date(),
    });
    await db.insert(agent).values({
      id: agentId,
      workspaceId: orgId,
      name: "Rewrite",
      slug: `rewrite-${run}`,
      status: "active",
    });
    const [row] = await db.select().from(agent).where(eq(agent.id, agentId));
    if (!row) throw new Error("agent not seeded");
    foundAgent = row;
  });

  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, orgId));
  });

  beforeEach(() => {
    spy.queries = [];
    spy.rewritePrompts = [];
    spy.weakQueries = new Set();
    spy.rewriteDelayMs = 0;
  });

  const turn = (content: string) =>
    executeGroundedChatTurn({
      foundAgent,
      workspaceId: orgId,
      visitorId: `vis_rw_${run}`,
      channel: "playground",
      messages: [{ role: "user", content }],
    });

  it("rewrites an Arabizi first message and retrieves for the original and the rewrite", async () => {
    // The Arabizi words alone find only a weak match: the rewrite is waited
    // for (#617).
    spy.weakQueries = new Set(["wsh awgat dawam el3yada?"]);
    const res = await turn("wsh awgat dawam el3yada?");
    await drain(res);
    expect(spy.rewritePrompts).toHaveLength(1);
    expect(spy.queries).toEqual(["wsh awgat dawam el3yada?", REWRITE_TEXT]);

    const rows = await db
      .select()
      .from(aiCostEvent)
      .where(
        and(
          eq(aiCostEvent.workspaceId, orgId),
          eq(aiCostEvent.promptTokens, 40),
          eq(aiCostEvent.completionTokens, 12),
          eq(aiCostEvent.status, "completed"),
        ),
      );
    // The rewrite is metered (the chat reply too, once it has streamed).
    expect(rows.length).toBeGreaterThanOrEqual(1);
  }, 30_000);

  // A dialect message: #617's drop and 800 ms deadline still apply to it.
  const dialect = "وش أوقات دوام العيادة؟";
  const arabizi = "wsh awgat dawam el3yada?";

  it("drops a slow rewrite when the original search is already grounded (#617)", async () => {
    spy.rewriteDelayMs = 1_500;
    const started = Date.now();
    const res = await turn(dialect);
    await drain(res);
    // Answered on the original's search, not after the 800 ms deadline.
    expect(Date.now() - started).toBeLessThan(700);
    expect(spy.queries).toEqual([dialect]);
    expect(spy.rewritePrompts).toHaveLength(1);
  }, 30_000);

  it("waits at most 800 ms for a rewrite of a weak search, then uses the original (#617)", async () => {
    spy.rewriteDelayMs = 5_000;
    spy.weakQueries = new Set([dialect]);
    const started = Date.now();
    const res = await turn(dialect);
    await drain(res);
    const waited = Date.now() - started;
    expect(waited).toBeGreaterThanOrEqual(780);
    expect(waited).toBeLessThan(2_000);
    expect(spy.queries).toEqual([dialect]);
  }, 30_000);

  it("waits for an Arabizi rewrite even when the original search is grounded (#933)", async () => {
    spy.rewriteDelayMs = 300;
    const res = await turn(arabizi);
    await drain(res);
    expect(spy.rewritePrompts).toHaveLength(1);
    expect(spy.queries).toEqual([arabizi, REWRITE_TEXT]);
  }, 30_000);

  it("gives an Arabizi rewrite up to 2 s, then uses the original (#933)", async () => {
    spy.rewriteDelayMs = 5_000;
    const started = Date.now();
    const res = await turn(arabizi);
    await drain(res);
    const waited = Date.now() - started;
    expect(waited).toBeGreaterThanOrEqual(1_980);
    expect(waited).toBeLessThan(3_500);
    expect(spy.queries).toEqual([arabizi]);
  }, 30_000);

  it("a clean first message goes to retrieval as typed, with no model call", async () => {
    const res = await turn("When are you open on Fridays?");
    await drain(res);
    expect(spy.rewritePrompts).toHaveLength(0);
    expect(spy.queries).toEqual(["When are you open on Fridays?"]);
  }, 30_000);

  it("a later turn keeps the multi-turn rewrite, not the first-turn one", async () => {
    // The playground sends its history with the message.
    const res = await executeGroundedChatTurn({
      foundAgent,
      workspaceId: orgId,
      visitorId: `vis_rw_${run}`,
      channel: "playground",
      messages: [
        { role: "user", content: "When are you open on Fridays?" },
        { role: "assistant", content: "We are open 9am to 5pm." },
        { role: "user", content: "and Saturdays?" },
      ],
    });
    await drain(res);
    expect(spy.rewritePrompts).toHaveLength(1);
    expect(spy.rewritePrompts[0]).toContain("Follow-up:");
    // The visitor's own words and the contextual fallback are searched
    // while the rewrite runs (#617); the rewritten query's search is the
    // one the model sees.
    expect(spy.queries).toEqual([
      "and Saturdays?",
      "When are you open on Fridays? and Saturdays?",
      FOLLOW_UP_TEXT,
    ]);
  }, 30_000);
});
