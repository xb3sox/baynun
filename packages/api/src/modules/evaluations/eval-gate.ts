import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import * as z from "zod";

import type { ArabicBenchmarkReport, ArabicSliceScore } from "./golden-arabic";
import type { PolicyAdherence } from "./scenario-scoring";

/**
 * Quality gates (issue #614): the Saudi dialect benchmark and the scenario
 * suite fail on a drop below thresholds set from a recorded baseline
 * (`docs/fixtures/eval-baseline.json`). Each generation mode has its own
 * baseline: `deterministic` (the fake provider, gated in CI by `pnpm test`)
 * and `live-openai` (the nightly run). A mode with no baseline is reported,
 * not gated. Pure: no database or model calls.
 */

export const EVAL_GENERATION_MODES = ["deterministic", "live-openai"] as const;
export type EvalGenerationMode = (typeof EVAL_GENERATION_MODES)[number];

/**
 * Allowed drop below the baseline. The fake provider is deterministic, so
 * any drop is a regression; a live model varies run to run.
 */
export const DEFAULT_GATE_TOLERANCE: Record<EvalGenerationMode, number> = {
  deterministic: 0,
  "live-openai": 0.05,
};

const EPSILON = 1e-9;

const score = z.number().min(0).max(1);

const sliceMetricsSchema = z.object({
  grounding: score,
  refusal: score,
  languageMatch: score,
});

const dialectBaselineSchema = z.object({
  recordedAt: z.string().min(1),
  datasetVersion: z.string().min(1),
  tolerance: score,
  slices: z.record(z.string(), sliceMetricsSchema),
});

const scenarioBaselineSchema = z.object({
  recordedAt: z.string().min(1),
  suiteVersion: z.string().min(1),
  tolerance: score,
  passRate: score,
  /** Scenario ids that passed: each must keep passing. */
  passed: z.array(z.string().min(1)),
});

export const evalBaselineSchema = z.object({
  dialect: z.object({
    deterministic: dialectBaselineSchema.optional(),
    "live-openai": dialectBaselineSchema.optional(),
  }),
  scenarios: z.object({
    deterministic: scenarioBaselineSchema.optional(),
    "live-openai": scenarioBaselineSchema.optional(),
  }),
});

export type EvalBaseline = z.infer<typeof evalBaselineSchema>;
export type DialectBaseline = z.infer<typeof dialectBaselineSchema>;
export type ScenarioBaseline = z.infer<typeof scenarioBaselineSchema>;

export interface ScenarioSuiteResult {
  id: string;
  passed: boolean;
  goalReached: boolean;
  grounded: boolean;
  /** Refusal, escalation and approval rules (issue #602). */
  policy: PolicyAdherence;
}

export interface ScenarioSuiteReport {
  suiteVersion: string;
  generationMode: EvalGenerationMode;
  results: ScenarioSuiteResult[];
}

export interface EvalGateResult {
  status: "passed" | "failed" | "no_baseline";
  failures: string[];
}

interface RecordOptions {
  tolerance: number;
  recordedAt: string;
}

const BASELINE_PATH = resolve(
  import.meta.dirname,
  "../../../../../docs/fixtures/eval-baseline.json",
);

export function resolveEvalBaselinePath(path?: string): string {
  return path ?? BASELINE_PATH;
}

export function loadEvalBaseline(path?: string): EvalBaseline {
  return evalBaselineSchema.parse(
    JSON.parse(readFileSync(resolveEvalBaselinePath(path), "utf8")),
  );
}

export function writeEvalBaseline(baseline: EvalBaseline, path?: string): void {
  writeFileSync(
    resolveEvalBaselinePath(path),
    `${JSON.stringify(evalBaselineSchema.parse(baseline), null, 2)}\n`,
    "utf8",
  );
}

export function toGenerationMode(value: string): EvalGenerationMode {
  const mode = EVAL_GENERATION_MODES.find((m) => m === value);
  if (!mode) throw new Error(`Unknown generation mode ${value}`);
  return mode;
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}

function allSlices(report: ArabicBenchmarkReport): ArabicSliceScore[] {
  return [report.overall, ...report.byDialect, ...report.byDomain];
}

export function dialectBaselineFromReport(
  report: ArabicBenchmarkReport,
  options: RecordOptions,
): DialectBaseline {
  return {
    recordedAt: options.recordedAt,
    datasetVersion: report.datasetVersion,
    tolerance: options.tolerance,
    slices: Object.fromEntries(
      allSlices(report).map((s) => [
        s.slice,
        {
          grounding: s.grounding,
          refusal: s.refusal,
          languageMatch: s.languageMatch,
        },
      ]),
    ),
  };
}

const DIALECT_METRICS = [
  ["grounding", "grounding"],
  ["refusal", "refusal"],
  ["languageMatch", "language match"],
] as const;

/** Every slice and metric of the baseline must stay above its threshold. */
export function checkDialectGate(
  report: ArabicBenchmarkReport,
  baseline: DialectBaseline | undefined,
): EvalGateResult {
  if (!baseline) return { status: "no_baseline", failures: [] };
  if (report.datasetVersion !== baseline.datasetVersion) {
    return {
      status: "failed",
      failures: [
        `Dataset ${report.datasetVersion} has no baseline (recorded for ${baseline.datasetVersion}); record a new one`,
      ],
    };
  }
  const bySlice = new Map(allSlices(report).map((s) => [s.slice, s]));
  const failures: string[] = [];
  for (const [name, expected] of Object.entries(baseline.slices)) {
    const current = bySlice.get(name);
    if (!current) {
      failures.push(`Slice ${name} is in the baseline, missing now`);
      continue;
    }
    for (const [key, label] of DIALECT_METRICS) {
      const threshold = Math.max(0, expected[key] - baseline.tolerance);
      if (current[key] + EPSILON < threshold) {
        failures.push(
          `${name} ${label} ${pct(current[key])} is below ${pct(threshold)} (baseline ${pct(expected[key])})`,
        );
      }
    }
  }
  return { status: failures.length > 0 ? "failed" : "passed", failures };
}

function passRate(report: ScenarioSuiteReport): number {
  if (report.results.length === 0) return 0;
  return round4(
    report.results.filter((r) => r.passed).length / report.results.length,
  );
}

export function scenarioBaselineFromReport(
  report: ScenarioSuiteReport,
  options: RecordOptions,
): ScenarioBaseline {
  return {
    recordedAt: options.recordedAt,
    suiteVersion: report.suiteVersion,
    tolerance: options.tolerance,
    passRate: passRate(report),
    passed: report.results.filter((r) => r.passed).map((r) => r.id),
  };
}

/**
 * The pass rate must stay above its threshold, and a deterministic run must
 * keep passing every scenario that passed in the baseline. A live run
 * varies per scenario, so it is gated on the pass rate alone.
 */
export function checkScenarioGate(
  report: ScenarioSuiteReport,
  baseline: ScenarioBaseline | undefined,
): EvalGateResult {
  if (!baseline) return { status: "no_baseline", failures: [] };
  if (report.suiteVersion !== baseline.suiteVersion) {
    return {
      status: "failed",
      failures: [
        `Suite ${report.suiteVersion} has no baseline (recorded for ${baseline.suiteVersion}); record a new one`,
      ],
    };
  }
  const failures: string[] = [];
  const rate = passRate(report);
  const threshold = Math.max(0, baseline.passRate - baseline.tolerance);
  if (rate + EPSILON < threshold) {
    failures.push(
      `Pass rate ${pct(rate)} is below ${pct(threshold)} (baseline ${pct(baseline.passRate)})`,
    );
  }
  if (report.generationMode === "deterministic") {
    const byId = new Map(report.results.map((r) => [r.id, r]));
    for (const id of baseline.passed) {
      const result = byId.get(id);
      if (!result) {
        failures.push(`Scenario ${id} passed in the baseline, missing now`);
      } else if (!result.passed) {
        failures.push(`Scenario ${id} passed in the baseline, fails now`);
      }
    }
  }
  return { status: failures.length > 0 ? "failed" : "passed", failures };
}

const STATUS_LABEL: Record<EvalGateResult["status"], string> = {
  passed: "PASS",
  failed: "FAIL",
  no_baseline: "no baseline (report only)",
};

export function formatGateResult(
  title: string,
  result: EvalGateResult,
): string {
  const lines = [`## ${title}: ${STATUS_LABEL[result.status]}`, ""];
  if (result.status === "no_baseline") {
    lines.push(
      "No baseline is recorded for this generation mode: the run is report only. Record one with `--record-baseline`.",
      "",
    );
  }
  for (const failure of result.failures) lines.push(`- ${failure}`);
  if (result.failures.length > 0) lines.push("");
  return lines.join("\n");
}
