import { parseChatModelId } from "./model-id";

import type { ArabicBenchmarkReport } from "../evaluations/golden-arabic";

/**
 * Issue #534: a model from a provider other than OpenAI joins the picker
 * only after a recorded passing run on the Saudi dialect golden set
 * (evaluations/golden-arabic.ts). The run is `eval:ar -- --model <id>` with
 * real keys; its record goes on the model's catalog entry. Pure: no env,
 * no database.
 */

/** `version` of docs/fixtures/golden-set-ar-dialects-v1.json. */
export const ARABIC_GOLDEN_SET_VERSION = "ar-dialects-v1";

const GOLDEN_SCORES = ["grounding", "refusal", "languageMatch"] as const;

/** Overall scores a run must reach (shares, 0..1). */
export const GOLDEN_PASS_THRESHOLDS: Readonly<
  Record<(typeof GOLDEN_SCORES)[number], number>
> = {
  grounding: 0.85,
  refusal: 0.9,
  languageMatch: 0.95,
};

/** One recorded run of a model on the golden set (its overall scores). */
export interface GoldenSetRun {
  datasetVersion: string;
  /** The report's generation mode: `live-<provider>` for a real run. */
  generationMode: string;
  /** When it ran (ISO 8601). */
  ranAt: string;
  grounding: number;
  refusal: number;
  languageMatch: number;
}

/** The record of a benchmark report, to paste on the catalog entry. */
export function goldenRunFromReport(
  report: ArabicBenchmarkReport,
): GoldenSetRun {
  return {
    datasetVersion: report.datasetVersion,
    generationMode: report.generationMode,
    ranAt: report.timestamp,
    grounding: report.overall.grounding,
    refusal: report.overall.refusal,
    languageMatch: report.overall.languageMatch,
  };
}

/**
 * Whether `run` lets `model` join the catalog: a live run on the model's own
 * provider, on the current dataset, at or above every threshold. No run
 * (unevaluated) or an offline run never passes.
 */
export function passesGoldenSet(
  model: string,
  run: GoldenSetRun | undefined,
): boolean {
  return !!run && goldenSetFailures(model, run).length === 0;
}

/** Why `run` does not let `model` in (empty: it passes), for the CLI. */
export function goldenSetFailures(model: string, run: GoldenSetRun): string[] {
  const mode = goldenRunGenerationMode(model, true);
  return [
    ...(run.datasetVersion === ARABIC_GOLDEN_SET_VERSION
      ? []
      : [`dataset ${run.datasetVersion}, not ${ARABIC_GOLDEN_SET_VERSION}`]),
    ...(run.generationMode === mode
      ? []
      : [`generation mode ${run.generationMode}, not ${mode}`]),
    ...GOLDEN_SCORES.filter(
      (key) => run[key] < GOLDEN_PASS_THRESHOLDS[key],
    ).map((key) => `${key} ${run[key]} < ${GOLDEN_PASS_THRESHOLDS[key]}`),
  ];
}

/**
 * The generation mode a golden-set run of `model` reports: the provider
 * that answered, or "deterministic" for the offline gateway (which answers
 * whatever model is named, so it never passes).
 */
export function goldenRunGenerationMode(model: string, live: boolean): string {
  return live ? `live-${parseChatModelId(model).provider}` : "deterministic";
}
