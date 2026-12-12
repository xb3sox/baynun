import { describe, expect, it, vi } from "vitest";

import { isChatLive, isEmbeddingLive } from "../ai/provider";
import {
  appendTrendHistory,
  evalGenerationMode,
  evaluateBenchmarkRegression,
  selectRagasBaseline,
} from "./benchmark-runner";

import type {
  RagasBenchmarkSummary,
  RagasTrendEntry,
} from "./benchmark-runner";

vi.mock("../ai/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ai/provider")>()),
  isChatLive: vi.fn<() => boolean>(() => false),
  isEmbeddingLive: vi.fn<() => boolean>(() => false),
}));

/**
 * Issue #624: a live run must only be compared to a live baseline, never to
 * the fake-provider (`deterministic`) one. Pure: no database or model calls.
 */

const fakeBaseline: RagasTrendEntry = {
  timestamp: "2026-11-19T13:54:14.676Z",
  commitSha: "3549f489",
  datasetVersion: "v0",
  generationMode: "deterministic",
  evaluatorMode: "heuristic-ragas",
  faithfulness: 1,
  answerRelevance: 0.9726,
  contextRelevance: 0.9726,
  citationValidity: 1,
  refusalPrecision: 1,
  answerableRate: 1,
  overallPassRate: 1,
  avgRetrievalMs: 5,
};

const liveBaseline: RagasTrendEntry = {
  ...fakeBaseline,
  timestamp: "2026-12-09T20:08:03.000Z",
  commitSha: "bb6b852f",
  generationMode: "live-openai",
  faithfulness: 0.9,
  answerRelevance: 0.94,
};

// Scores of the first live nightly run (run 48393594791).
const liveSummary: RagasBenchmarkSummary = {
  totalQuestions: 50,
  answerableCount: 35,
  outOfDomainCount: 15,
  answeredCount: 34,
  answerableRate: 0.9714,
  faithfulness: 0.9007,
  answerRelevance: 0.9366,
  contextRelevance: 0.9726,
  citationValidity: 1,
  refusalPrecision: 1,
  overallPassRate: 0.96,
  avgRetrievalMs: 40,
};

describe("selectRagasBaseline", () => {
  it("returns the latest entry of the same generation mode", () => {
    const trend = [
      fakeBaseline,
      liveBaseline,
      { ...fakeBaseline, commitSha: "later000" },
    ];
    expect(selectRagasBaseline(trend, "live-openai", "v0")?.commitSha).toBe(
      "bb6b852f",
    );
    expect(selectRagasBaseline(trend, "deterministic", "v0")?.commitSha).toBe(
      "later000",
    );
  });

  it("returns null when the mode has no entry", () => {
    expect(selectRagasBaseline([fakeBaseline], "live-openai", "v0")).toBeNull();
  });
});

describe("selectRagasBaseline dataset match", () => {
  it("ignores an entry of the same mode but another dataset version", () => {
    const trend = [liveBaseline, { ...liveBaseline, datasetVersion: "v1" }];
    expect(
      selectRagasBaseline(trend, "live-openai", "v0")?.datasetVersion,
    ).toBe("v0");
    expect(selectRagasBaseline([liveBaseline], "live-openai", "v2")).toBeNull();
  });
});

describe("evalGenerationMode", () => {
  it("counts live embeddings with fake chat as live-openai", () => {
    vi.mocked(isChatLive).mockReturnValue(false);
    vi.mocked(isEmbeddingLive).mockReturnValue(true);
    expect(evalGenerationMode()).toBe("live-openai");
  });

  it("is deterministic only when chat and embeddings are both fake", () => {
    vi.mocked(isChatLive).mockReturnValue(false);
    vi.mocked(isEmbeddingLive).mockReturnValue(false);
    expect(evalGenerationMode()).toBe("deterministic");
  });
});

describe("evaluateBenchmarkRegression across generation modes", () => {
  it("fails a live run below the hard live faithfulness floor (0.80)", () => {
    const result = evaluateBenchmarkRegression(
      { ...liveSummary, faithfulness: 0.79 },
      null,
      undefined,
      "live-openai",
    );
    expect(result.passed).toBe(false);
    expect(
      result.failures.some((f) => f.startsWith("Faithfulness 0.7900")),
    ).toBe(true);
  });

  it("does not compare a live run to a deterministic baseline", () => {
    const result = evaluateBenchmarkRegression(
      liveSummary,
      fakeBaseline,
      undefined,
      "live-openai",
    );
    expect(result.passed).toBe(true);
    expect(result.failures.some((f) => f.includes("regressed"))).toBe(false);
    expect(result.deltas.faithfulness).toBeNull();
    expect(
      result.warnings.some((w) => w.includes("No `live-openai` baseline")),
    ).toBe(true);
  });

  it("keeps the live faithfulness floor as a warning, not a failure", () => {
    const result = evaluateBenchmarkRegression(
      liveSummary,
      liveBaseline,
      undefined,
      "live-openai",
    );
    expect(result.passed).toBe(true);
    expect(
      result.warnings.some((w) => w.startsWith("Faithfulness 0.9007")),
    ).toBe(true);
    expect(result.deltas.faithfulness).toBe(0.0007);
  });

  it("fails a live run on a real drop from the live baseline", () => {
    const result = evaluateBenchmarkRegression(
      { ...liveSummary, faithfulness: 0.82 },
      liveBaseline,
      undefined,
      "live-openai",
    );
    expect(result.passed).toBe(false);
    expect(
      result.failures.some((f) => f.startsWith("Faithfulness regressed")),
    ).toBe(true);
  });

  it("allows live run-to-run noise within the live tolerance", () => {
    const result = evaluateBenchmarkRegression(
      { ...liveSummary, faithfulness: 0.86 },
      liveBaseline,
      undefined,
      "live-openai",
    );
    expect(result.failures).toHaveLength(0);
  });

  it("still fails a deterministic run below the faithfulness floor", () => {
    const result = evaluateBenchmarkRegression(liveSummary, fakeBaseline);
    expect(result.passed).toBe(false);
    expect(
      result.failures.some((f) => f.startsWith("Faithfulness 0.9007")),
    ).toBe(true);
  });
});

describe("appendTrendHistory", () => {
  it("caps history per generation mode so live runs never evict the fake baseline", () => {
    const lives = Array.from({ length: 5 }, (_, i) => ({
      ...liveBaseline,
      commitSha: `live000${i}`,
    }));
    const trend = lives.reduce(
      (acc, entry) => appendTrendHistory(acc, entry, 3),
      [fakeBaseline],
    );
    expect(
      trend.filter((e) => e.generationMode === "deterministic"),
    ).toHaveLength(1);
    expect(
      trend
        .filter((e) => e.generationMode === "live-openai")
        .map((e) => e.commitSha),
    ).toEqual(["live0002", "live0003", "live0004"]);
  });
});
