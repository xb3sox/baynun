import { describe, expect, it } from "vitest";

import {
  checkDialectGate,
  checkScenarioGate,
  dialectBaselineFromReport,
  formatGateResult,
  scenarioBaselineFromReport,
} from "./eval-gate";

import type { ScenarioSuiteReport } from "./eval-gate";
import type { ArabicBenchmarkReport, ArabicSliceScore } from "./golden-arabic";

function slice(
  name: string,
  scores: Partial<ArabicSliceScore> = {},
): ArabicSliceScore {
  return {
    slice: name,
    cases: 10,
    answerable: 8,
    grounding: 0.5,
    refusal: 0.6,
    languageMatch: 0.9,
    ...scores,
  };
}

function report(
  overall: Partial<ArabicSliceScore> = {},
  najdi: Partial<ArabicSliceScore> = {},
): ArabicBenchmarkReport {
  return {
    system: "baynun",
    datasetVersion: "ar-dialects-v1",
    generationMode: "deterministic",
    timestamp: "2026-12-09T00:00:00.000Z",
    overall: slice("overall", overall),
    byDialect: [slice("najdi", najdi)],
    byDomain: [slice("clinics")],
    cases: [],
  };
}

function suite(passed: Record<string, boolean>): ScenarioSuiteReport {
  return {
    suiteVersion: "eval-gate-scenarios-v1",
    generationMode: "deterministic",
    results: Object.entries(passed).map(([id, ok]) => ({
      id,
      passed: ok,
      goalReached: ok,
      grounded: true,
      policy: { refusal: ok, escalation: true, approval: true, adhered: ok },
    })),
  };
}

describe("dialect gate (issue #614)", () => {
  const baseline = dialectBaselineFromReport(report(), {
    tolerance: 0.05,
    recordedAt: "2026-12-09",
  });

  it("records every slice's scores from a run", () => {
    expect(baseline).toMatchObject({
      datasetVersion: "ar-dialects-v1",
      tolerance: 0.05,
      slices: {
        overall: { grounding: 0.5, refusal: 0.6, languageMatch: 0.9 },
        najdi: { grounding: 0.5 },
        clinics: { refusal: 0.6 },
      },
    });
  });

  it("passes a run at the baseline or within its tolerance", () => {
    expect(checkDialectGate(report(), baseline).status).toBe("passed");
    expect(checkDialectGate(report({ grounding: 0.45 }), baseline).status).toBe(
      "passed",
    );
  });

  it("fails a drop below the threshold of any slice and names it", () => {
    const result = checkDialectGate(
      report({}, { languageMatch: 0.8 }),
      baseline,
    );
    expect(result.status).toBe("failed");
    expect(result.failures).toEqual([
      "najdi language match 80.0% is below 85.0% (baseline 90.0%)",
    ]);
  });

  it("fails a run on another dataset version, and reports without a baseline", () => {
    expect(
      checkDialectGate({ ...report(), datasetVersion: "v2" }, baseline),
    ).toMatchObject({ status: "failed" });
    expect(checkDialectGate(report(), undefined)).toEqual({
      status: "no_baseline",
      failures: [],
    });
  });
});

describe("scenario gate (issue #614)", () => {
  const baseline = scenarioBaselineFromReport(
    suite({ a: true, b: true, c: false }),
    { tolerance: 0, recordedAt: "2026-12-09" },
  );

  it("records the pass rate and the scenarios that passed", () => {
    expect(baseline).toMatchObject({
      suiteVersion: "eval-gate-scenarios-v1",
      passRate: 0.6667,
      passed: ["a", "b"],
    });
  });

  it("passes the same or a better run", () => {
    expect(
      checkScenarioGate(suite({ a: true, b: true, c: false }), baseline).status,
    ).toBe("passed");
    expect(
      checkScenarioGate(suite({ a: true, b: true, c: true }), baseline).status,
    ).toBe("passed");
  });

  it("fails when a scenario that passed in the baseline fails now", () => {
    const result = checkScenarioGate(
      suite({ a: true, b: false, c: true }),
      baseline,
    );
    expect(result.status).toBe("failed");
    expect(result.failures).toEqual([
      "Scenario b passed in the baseline, fails now",
    ]);
  });

  it("fails a missing baseline scenario and a lower pass rate", () => {
    const result = checkScenarioGate(suite({ a: true, c: false }), baseline);
    expect(result.failures).toEqual([
      "Pass rate 50.0% is below 66.7% (baseline 66.7%)",
      "Scenario b passed in the baseline, missing now",
    ]);
  });

  it("formats a result as markdown", () => {
    const markdown = formatGateResult(
      "Scenario gate",
      checkScenarioGate(suite({ a: false, b: true }), baseline),
    );
    expect(markdown).toContain("## Scenario gate: FAIL");
    expect(markdown).toContain(
      "- Scenario a passed in the baseline, fails now",
    );
    expect(
      formatGateResult("Dialect gate", { status: "no_baseline", failures: [] }),
    ).toContain("report only");
  });
});
