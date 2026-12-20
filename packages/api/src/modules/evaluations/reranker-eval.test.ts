import { describe, expect, it } from "vitest";

import {
  RERANKER_MAX_ADDED_P95_MS,
  RERANKER_MIN_GAIN,
  createRerankStats,
  createSuiteReranker,
  formatRerankerComparison,
  p95,
  summarizeRerankerRun,
  withRerankStats,
} from "./reranker-eval";

import type { IReranker } from "../core/contracts";
import type { ArabicBenchmarkReport, ArabicCaseScore } from "./golden-arabic";

function report(grounded: boolean[]): ArabicBenchmarkReport {
  const cases = grounded.map((g, i): ArabicCaseScore => ({
    id: `c${i}`,
    dialect: "najdi",
    domain: "retail",
    answerable: true,
    refused: false,
    refusalCorrect: true,
    grounded: g,
    replyLanguage: "ar",
    languageMatch: true,
    retrievalHit: g,
  }));
  const slice = {
    slice: "overall",
    cases: cases.length,
    answerable: cases.length,
    grounding: grounded.filter(Boolean).length / grounded.length,
    refusal: 1,
    languageMatch: 1,
  };
  return {
    system: "baynun",
    datasetVersion: "v1",
    generationMode: "pipeline",
    timestamp: "2026-12-20T00:00:00Z",
    overall: slice,
    byDialect: [],
    byDomain: [],
    cases,
  };
}

describe("p95", () => {
  it("is the nearest-rank 95th percentile", () => {
    expect(p95([])).toBe(0);
    expect(p95([5])).toBe(5);
    expect(p95(Array.from({ length: 20 }, (_, i) => i + 1))).toBe(19);
  });
});

const input = {
  workspaceId: "org_x",
  query: "q",
  candidates: [],
  topN: 1,
  minScoreThreshold: 0,
};

describe("createSuiteReranker", () => {
  it("keeps a late dialect call's cost in the dialect stats", async () => {
    const pending: Array<() => void> = [];
    const suite = createSuiteReranker((stats) => ({
      rerank: () =>
        new Promise((resolve) =>
          pending.push(() => {
            stats.costUsd += 0.01;
            resolve([]);
          }),
        ),
    }));
    const dialectCall = suite.reranker.rerank(input);
    suite.endDialect();
    const clarifyCall = suite.reranker.rerank(input);
    for (const settle of pending) settle();
    await Promise.all([dialectCall, clarifyCall]);
    expect(suite.dialect.costUsd).toBeCloseTo(0.01);
  });
});

describe("withRerankStats", () => {
  it("records latency, calls and errors of the wrapped reranker", async () => {
    const stats = createRerankStats();
    const ok: IReranker = { rerank: async () => [] };
    const bad: IReranker = {
      rerank: async () => {
        throw new Error("down");
      },
    };
    await withRerankStats(ok, stats).rerank(input);
    await expect(withRerankStats(bad, stats).rerank(input)).rejects.toThrow(
      "down",
    );
    expect(stats.latenciesMs).toHaveLength(2);
    expect(stats.errors).toBe(1);
  });

  it("records a pending call at the timeout, once", async () => {
    const stats = createRerankStats();
    const pending: Array<(value: []) => void> = [];
    const slow: IReranker = {
      rerank: () => new Promise((resolve) => pending.push(resolve)),
    };
    const call = withRerankStats(slow, stats, { timeoutMs: 10 }).rerank(input);
    await new Promise((r) => setTimeout(r, 30));
    expect(stats.latenciesMs).toEqual([10]);
    expect(stats.timeouts).toBe(1);
    pending[0]?.([]);
    await call;
    expect(stats.latenciesMs).toEqual([10]);
  });

  it("skips the call when the reservation is refused", async () => {
    const stats = createRerankStats();
    let called = false;
    const r: IReranker = {
      rerank: async () => {
        called = true;
        return [];
      },
    };
    await expect(
      withRerankStats(r, stats, { reserve: () => false }).rerank(input),
    ).rejects.toThrow("token cap");
    expect(called).toBe(false);
  });
});

describe("summarizeRerankerRun and verdict (#605)", () => {
  const arEn = new Set(["c0", "c1"]);
  const off = summarizeRerankerRun({
    mode: "off",
    report: report([false, true, false, true]),
    stats: { latenciesMs: [1, 1], errors: 0, timeouts: 0, costUsd: 0 },
    arEnCaseIds: arEn,
  });

  it("computes overall and Arabic → English grounding", () => {
    expect(off.grounding).toBe(0.5);
    expect(off.groundingArEn).toBe(0.5);
    expect(off.arEnCases).toBe(2);
  });

  it("passes only with the gain and the latency budget", () => {
    const fast = summarizeRerankerRun({
      mode: "llm",
      report: report([true, true, false, true]),
      stats: {
        latenciesMs: [200, 250],
        errors: 0,
        timeouts: 0,
        costUsd: 0.004,
      },
      arEnCaseIds: arEn,
    });
    const slow = { ...fast, mode: "embedding" as const, p95Ms: 900 };
    const md = formatRerankerComparison(off, [fast, slow]);
    expect(RERANKER_MIN_GAIN).toBe(0.05);
    expect(RERANKER_MAX_ADDED_P95_MS).toBe(300);
    expect(md).toContain("| llm |");
    expect(md).toContain("+25.0 pts");
    expect(md).toMatch(/llm.*meets target/);
    expect(md).toMatch(/embedding.*misses target/);
    expect(md).toContain("Winner: `llm`");
  });

  it("names no winner when none meets the target", () => {
    const flat = summarizeRerankerRun({
      mode: "llm",
      report: report([false, true, false, true]),
      stats: { latenciesMs: [100], errors: 0, timeouts: 0, costUsd: 0.001 },
      arEnCaseIds: arEn,
    });
    expect(formatRerankerComparison(off, [flat])).toContain(
      "No reranker meets the target: ship with `RETRIEVAL_RERANKER` off",
    );
  });
});
