import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { builtInModelPrice } from "../ai/pricing";
import { LIVE_EVAL_DEFAULT_CHAT_MODEL } from "./live-eval-provider";
import {
  formatReplyLine,
  formatReplyMetricsReport,
  meetsReplyBudget,
  parseReplyMetrics,
  recordReplies,
  REPLY_BUDGET,
  replyMetricsSink,
  summarizeReplies,
} from "./reply-metrics";
import { startReplyTurn } from "./reply-turn";

import type { IModelGateway, StreamGenerationInput } from "../core/contracts";
import type { ReplyMetric } from "./reply-metrics";

/**
 * Fake clock and gateway (no provider call): $1 per token. The answer's
 * stream yields its first text 300 ms after the call starts; its own
 * metrics cost $5.
 */
function fakeTurnGateway(clock: { ms: number }, escalate: boolean) {
  const gateway: IModelGateway = {
    calculateCost: (_model, prompt, completion) => prompt + completion,
    async streamText(input) {
      if (escalate) {
        await input.onCascadeEscalation?.({
          model: "cheap",
          reason: "unsure",
          promptTokens: 1,
          completionTokens: 1,
          durationMs: 50,
        });
      }
      await input.onFinish?.({
        model: "strong",
        text: "answer",
        promptTokens: 3,
        completionTokens: 2,
        durationMs: 900,
        ttftMs: 300,
      });
      return {
        toUIMessageStreamResponse: () => new Response(""),
        textStream: (async function* () {
          clock.ms += 300;
          yield "ans";
          clock.ms += 600;
          yield "wer";
        })(),
        getMetrics: async () => ({
          promptTokens: 3,
          completionTokens: 2,
          estimatedCostUsd: 5,
          latencyMs: 900,
        }),
      };
    },
  };
  return gateway;
}

const call: StreamGenerationInput = {
  workspaceId: "ws",
  agentId: "agt",
  model: "strong",
  temperature: 0,
  maxTokens: 50,
  systemInstructions: "sys",
  messages: [{ role: "user", content: "q" }],
};

const metric = (ttftMs: number, costUsd: number): ReplyMetric => ({
  suite: "ragas",
  model: "m",
  ttftMs,
  latencyMs: ttftMs * 2,
  costUsd,
});

describe("startReplyTurn", () => {
  it("measures from the turn's start: rewrite and retrieval included", async () => {
    const clock = { ms: 1000 };
    const recorded: Array<Omit<ReplyMetric, "suite">> = [];
    const gateway = fakeTurnGateway(clock, true);
    let finished = false;
    const turn = startReplyTurn({
      record: (m) => recorded.push(m),
      model: "strong",
      calculateCost: (model, prompt, completion) =>
        gateway.calculateCost(model, prompt, completion),
      now: () => clock.ms,
    });
    // Query rewrite (cost $0.5) and retrieval take 400 ms before the answer.
    turn.addCost(0.5);
    clock.ms += 400;
    const stream = await gateway.streamText(
      turn.instrument({
        ...call,
        onFinish: async () => {
          finished = true;
        },
      }),
    );
    expect(await turn.readText(stream)).toBe("answer");
    turn.finish();
    // TTFT 400 + 300; cost: rewrite 0.5 + answer 5 + escalated attempt 2.
    expect(recorded).toEqual([
      { model: "strong", ttftMs: 700, latencyMs: 1300, costUsd: 7.5 },
    ]);
    expect(finished).toBe(true);
  });

  it("records a refused turn (no answer) as shown when it ends", () => {
    const clock = { ms: 0 };
    const recorded: Array<Omit<ReplyMetric, "suite">> = [];
    const turn = startReplyTurn({
      record: (m) => recorded.push(m),
      model: "strong",
      calculateCost: () => 0,
      now: () => clock.ms,
    });
    turn.addCost(0.25);
    clock.ms += 120;
    turn.finish();
    expect(recorded).toEqual([
      { model: "strong", ttftMs: 120, latencyMs: 120, costUsd: 0.25 },
    ]);
  });

  it("records nothing without a recorder", async () => {
    const clock = { ms: 0 };
    const gateway = fakeTurnGateway(clock, false);
    const turn = startReplyTurn({
      model: "strong",
      calculateCost: (model, prompt, completion) =>
        gateway.calculateCost(model, prompt, completion),
    });
    const stream = await gateway.streamText(turn.instrument(call));
    expect(await turn.readText(stream)).toBe("answer");
    expect(() => turn.finish()).not.toThrow();
  });
});

describe("reply metrics report", () => {
  it("sets the TTFT budget with a margin over the measured p95 (#617)", () => {
    // All replies, run 50636171998: 1,233 ms; 1.5 s for variance margin.
    expect(REPLY_BUDGET.ttftP95Ms).toBe(1500);
  });

  it("passes within the budget (at it too) and fails past it", () => {
    const budget = REPLY_BUDGET.ttftP95Ms;
    const within = summarizeReplies([
      metric(100, 0.001),
      metric(budget, 0.014),
    ]);
    expect(within).toMatchObject({ ttftPass: true, costPass: true });
    const slow = summarizeReplies([
      metric(100, 0.001),
      metric(budget + 100, 0.04),
    ]);
    expect(slow).toMatchObject({
      ttftP95Ms: budget + 100,
      costMeanUsd: 0.0205,
      costP95Usd: 0.04,
      ttftPass: false,
      costPass: false,
    });
    // The cost budget is on the p95 (3.3.1), not the mean.
    const spiky = summarizeReplies([metric(100, 0.001), metric(100, 0.02)]);
    expect(spiky.costMeanUsd).toBeLessThan(0.015);
    expect(spiky.costPass).toBe(false);
  });

  it("fails the gate when all replies miss the budget, never with no reply", () => {
    const budget = REPLY_BUDGET.ttftP95Ms;
    expect(meetsReplyBudget([metric(100, 0.001), metric(budget, 0.001)])).toBe(
      true,
    );
    expect(
      meetsReplyBudget([metric(100, 0.001), metric(budget + 1, 0.001)]),
    ).toBe(false);
    expect(meetsReplyBudget([metric(100, 0.001), metric(100, 0.02)])).toBe(
      false,
    );
    expect(meetsReplyBudget([])).toBe(true);
  });

  it("reports each suite and all replies with pass/fail", () => {
    const report = formatReplyMetricsReport([
      metric(100, 0.001),
      { ...metric(2000, 0.001), suite: "scenarios" },
    ]);
    expect(report).toContain("| ragas | 1 | 100 | 100 | 200 |");
    expect(report).toContain("| scenarios | 1 | 2000 |");
    expect(report).toMatch(
      /\| \*\*All replies\*\* \| 2 .*❌ fail \| ✅ pass \|/,
    );
    expect(formatReplyMetricsReport([])).toContain("No finished replies");
  });

  it("round-trips replies through the JSON lines sink", () => {
    const path = join(mkdtempSync(join(tmpdir(), "replies-")), "r.jsonl");
    const sink = replyMetricsSink("ragas", path);
    sink({ model: "m", ttftMs: 1, latencyMs: 2, costUsd: 0.5 });
    sink({ model: "m", ttftMs: 3, latencyMs: 4, costUsd: 0.25 });
    expect(parseReplyMetrics(readFileSync(path, "utf8"))).toEqual([
      { suite: "ragas", model: "m", ttftMs: 1, latencyMs: 2, costUsd: 0.5 },
      { suite: "ragas", model: "m", ttftMs: 3, latencyMs: 4, costUsd: 0.25 },
    ]);
    expect(() => parseReplyMetrics('{"suite":"x"}')).toThrow(/model/);
  });
});

describe("per-reply line in each suite report (issue #872)", () => {
  it.each(Object.entries(LIVE_EVAL_DEFAULT_CHAT_MODEL))(
    "prints cost and latency per reply on %s",
    (_provider, model) => {
      const price = builtInModelPrice(model);
      // A priced model: the reply cost is never a silent $0.
      expect(price?.inputUsd).toBeGreaterThan(0);
      expect(price?.outputUsd).toBeGreaterThan(0);
      const replies = recordReplies("ragas", "");
      for (const [latencyMs, costUsd] of [
        [100, 0.001],
        [300, 0.003],
      ] as const) {
        replies.onReply({ model, ttftMs: 50, latencyMs, costUsd });
      }
      expect(summarizeReplies(replies.metrics).latencyMeanMs).toBe(200);
      const line = formatReplyLine(replies.metrics);
      expect(line).toContain(`2 replies, ${model}`);
      expect(line).toContain("cost mean $0.00200");
      expect(line).toContain("latency mean 200 ms");
      expect(line).toMatch(/p95 \d+ ms; TTFT p95 50 ms/);
    },
  );

  it("says when a suite recorded no reply", () => {
    expect(formatReplyLine([], "Per reply, cascade arm")).toContain(
      "Per reply, cascade arm: no finished replies were recorded.",
    );
  });
});
