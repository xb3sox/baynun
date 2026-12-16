import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  formatReplyMetricsReport,
  parseReplyMetrics,
  percentile,
  replyMetricsSink,
  summarizeReplies,
  withReplyMetrics,
} from "./reply-metrics";

import type { IModelGateway, StreamGenerationInput } from "../core/contracts";
import type { ReplyMetric } from "./reply-metrics";

/** Fake gateway (no provider call): $1 per token, fixed timings. */
function fakeGateway(escalate: boolean): IModelGateway {
  return {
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
          yield "answer";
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

describe("withReplyMetrics", () => {
  it("records TTFT, latency and cost, escalated attempts included", async () => {
    const recorded: Array<Omit<ReplyMetric, "suite">> = [];
    let finished = false;
    const gateway = withReplyMetrics(fakeGateway(true), (m) =>
      recorded.push(m),
    );
    await gateway.streamText({
      ...call,
      onFinish: async () => {
        finished = true;
      },
    });
    expect(recorded).toEqual([
      { model: "strong", ttftMs: 300, latencyMs: 900, costUsd: 7 },
    ]);
    expect(finished).toBe(true);
  });
});

describe("reply metrics report", () => {
  it("takes nearest-rank percentiles", () => {
    const values = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(values, 50)).toBe(10);
    expect(percentile(values, 95)).toBe(19);
    expect(percentile([], 95)).toBe(0);
  });

  it("passes within the budget and fails past it", () => {
    const within = summarizeReplies([metric(100, 0.001), metric(700, 0.01)]);
    expect(within).toMatchObject({ ttftPass: true, costPass: true });
    const slow = summarizeReplies([metric(100, 0.001), metric(900, 0.04)]);
    expect(slow).toMatchObject({
      ttftP95Ms: 900,
      costMeanUsd: 0.0205,
      costP95Usd: 0.04,
      ttftPass: false,
      costPass: false,
    });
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
