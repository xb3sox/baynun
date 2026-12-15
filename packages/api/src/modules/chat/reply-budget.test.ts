import { describe, expect, it } from "vitest";

import {
  checkReplyBudget,
  createReplyMeter,
  percentile,
  REPLY_STEPS,
} from "./reply-budget";

import type { ReplyUsage } from "./reply-budget";

const reply = (ttftMs: number | null, costUsd: number): ReplyUsage => {
  const meter = createReplyMeter();
  meter.add("generate", { costUsd });
  return meter.finish({ ttftMs, totalMs: (ttftMs ?? 0) + 100 });
};

describe("reply meter (#617)", () => {
  it("records every step, sums a step that runs twice, totals the cost", () => {
    const meter = createReplyMeter();
    meter.add("rewrite", {
      durationMs: 30,
      promptTokens: 40,
      completionTokens: 10,
      costUsd: 0.0001,
    });
    meter.add("rewrite", { durationMs: 20, promptTokens: 5, costUsd: 0.0002 });
    meter.add("retrieve", { durationMs: 12, promptTokens: 8, costUsd: 1e-6 });
    meter.add("rerank", { durationMs: 1 });
    meter.add("generate", {
      durationMs: 400,
      promptTokens: 900,
      completionTokens: 60,
      costUsd: 0.0002,
    });
    meter.add("checks", { durationMs: 2 });

    const usage = meter.finish({ ttftMs: 250, totalMs: 470 });

    expect(Object.keys(usage.steps)).toEqual([...REPLY_STEPS]);
    expect(usage.steps.rewrite).toEqual({
      durationMs: 50,
      promptTokens: 45,
      completionTokens: 10,
      costUsd: expect.closeTo(0.0003, 10),
    });
    expect(usage.costUsd).toBeCloseTo(0.000501, 10);
    expect(usage.ttftMs).toBe(250);
    expect(usage.totalMs).toBe(470);
  });

  it("ignores negative readings (a clock that went backwards)", () => {
    const meter = createReplyMeter();
    meter.add("checks", { durationMs: -5, costUsd: -1 });
    const usage = meter.finish({ ttftMs: 0, totalMs: 0 });
    expect(usage.steps.checks.durationMs).toBe(0);
    expect(usage.costUsd).toBe(0);
  });
});

describe("percentile", () => {
  it("is the nearest-rank p95", () => {
    const values = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(values, 95)).toBe(19);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 95)).toBe(0);
  });
});

describe("checkReplyBudget (#617)", () => {
  const budget = { ttftP95Ms: 1000, costUsdP95: 0.001 };

  it("passes a batch whose p95 is within the budget", () => {
    const replies = Array.from({ length: 20 }, () => reply(400, 0.0005));
    expect(checkReplyBudget(replies, budget)).toMatchObject({
      isWithinBudget: true,
      breaches: [],
    });
  });

  it("fails on a slow p95 and names the breach", () => {
    const replies = [
      ...Array.from({ length: 18 }, () => reply(400, 0.0005)),
      reply(1500, 0.0005),
      reply(1600, 0.0005),
    ];
    const result = checkReplyBudget(replies, budget);
    expect(result.isWithinBudget).toBe(false);
    expect(result.ttftP95Ms).toBe(1500);
    expect(result.breaches).toEqual([
      "p95 time to first token 1500 ms > 1000 ms",
    ]);
  });

  it("fails on a costly p95", () => {
    const replies = Array.from({ length: 20 }, () => reply(400, 0.002));
    const result = checkReplyBudget(replies, budget);
    expect(result.isWithinBudget).toBe(false);
    expect(result.breaches).toEqual(["p95 cost per reply $0.002 > $0.001"]);
  });

  it("counts a reply that showed no text as over the time budget", () => {
    const replies = Array.from({ length: 20 }, () => reply(null, 0));
    expect(checkReplyBudget(replies, budget).isWithinBudget).toBe(false);
  });
});
