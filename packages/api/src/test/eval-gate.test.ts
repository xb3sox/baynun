/**
 * Issue #614: the Saudi dialect benchmark and the scenario suite are a CI
 * gate, not a report. Both play the production pipeline on the fake provider
 * (never a paid one) and must stay at or above the recorded `deterministic`
 * baseline in docs/fixtures/eval-baseline.json. A change that lowers a score
 * fails `pnpm test`; one that raises it re-records the baseline
 * (`eval:ar -- --record-baseline`, `eval:scenarios -- --record-baseline`).
 */
import { describe, expect, it, vi } from "vitest";

import { runArabicDialectBenchmark } from "../modules/evaluations/benchmark-runner";
import {
  checkDialectGate,
  checkScenarioGate,
  loadEvalBaseline,
} from "../modules/evaluations/eval-gate";
import {
  runScenarioSuite,
  runScenarioSuiteRepeated,
} from "../modules/evaluations/scenario-suite";

// Tests never reach a paid provider, and the baseline is offline: chat and
// embeddings both run on the fake provider even with OPENAI_API_KEY set.
vi.mock("../modules/ai/provider", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/ai/provider")>();
  const offline = {
    ...actual.aiConfig,
    chatProvider: "offline" as const,
    embeddingProvider: "offline" as const,
  };
  return {
    ...actual,
    aiConfig: offline,
    isChatLive: () => false,
    isEmbeddingLive: () => false,
    configuredEmbeddingOrigin: () => actual.configuredEmbeddingOrigin(offline),
    expectedSourceEmbeddingModel: (model: string | null | undefined) =>
      actual.expectedSourceEmbeddingModel(model, offline),
    isSourceEmbeddingCompatible: (model: string | null | undefined) =>
      actual.isSourceEmbeddingCompatible(model, offline),
    isConfiguredEmbeddingOrigin: (
      stored: Parameters<typeof actual.isConfiguredEmbeddingOrigin>[0],
    ) => actual.isConfiguredEmbeddingOrigin(stored, offline),
  };
});

describe("eval quality gate (issue #614)", () => {
  const baseline = loadEvalBaseline();

  it("keeps the dialect benchmark at or above its recorded baseline", async () => {
    const report = await runArabicDialectBenchmark();
    expect(report.generationMode).toBe("deterministic");
    expect(checkDialectGate(report, baseline.dialect.deterministic)).toEqual({
      status: "passed",
      failures: [],
    });
  }, 120_000);

  it("keeps the scenario suite at or above its recorded baseline", async () => {
    const report = await runScenarioSuite();
    expect(report.generationMode).toBe("deterministic");
    expect(report.results.length).toBeGreaterThan(0);
    expect(checkScenarioGate(report, baseline.scenarios.deterministic)).toEqual(
      { status: "passed", failures: [] },
    );
  }, 120_000);

  // Issue #602: the fake provider is deterministic, so this checks only the
  // repeat mechanism; the nightly live run measures real consistency.
  it("plays the suite k times and reports pass-all-k and policy adherence", async () => {
    const { reports, consistency } = await runScenarioSuiteRepeated(2);
    expect(reports).toHaveLength(2);
    expect(consistency.k).toBe(2);
    const [first] = reports;
    expect(consistency.scenarios).toHaveLength(first?.results.length ?? 0);
    for (const scenario of consistency.scenarios) {
      const passedFirst = first?.results.find((r) => r.id === scenario.id);
      expect(scenario.passes).toBe(passedFirst?.passed ? 2 : 0);
    }
    for (const result of first?.results ?? []) {
      expect(result.policy.adhered).toBe(
        result.policy.refusal &&
          result.policy.escalation &&
          result.policy.approval,
      );
    }
  }, 240_000);
});
