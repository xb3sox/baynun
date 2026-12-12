/**
 * Offline outcome eval (issue #607): the hand-labelled conversations of
 * `docs/fixtures/conversation-outcome-v1.json` (Arabic and English) run
 * through the real extraction (prompt, structured output, normalization)
 * and `deriveConversationOutcome` with the fixture's database signals, and
 * the result is scored against the hand label. The model is a parameter:
 * the tests pass a fake one, `eval:outcome` the live utility model.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as z from "zod";

import { CONVERSATION_OUTCOMES } from "@workspace/db/schema";

import { extractConversationAnalysis } from "./extract";
import { deriveConversationOutcome, lastReplyRefused } from "./outcome";

import type { OutcomeSignals } from "./outcome";
import type { ConversationOutcome } from "@workspace/db/schema";
import type { LanguageModel } from "ai";

/** The accuracy the issue asks for. */
export const OUTCOME_ACCURACY_TARGET = 0.85;

const caseSchema = z.object({
  id: z.string().min(1),
  language: z.enum(["ar", "en"]),
  domain: z.string().min(1),
  label: z.enum(CONVERSATION_OUTCOMES),
  signals: z.object({
    humanInvolved: z.boolean(),
    appointmentRequested: z.boolean(),
    leadCaptured: z.boolean(),
  }),
  transcript: z
    .array(
      z.object({
        role: z.enum(["visitor", "agent", "human"]),
        content: z.string().min(1),
        refused: z.boolean().optional(),
      }),
    )
    .min(1),
  note: z.string().optional(),
});

const datasetSchema = z.object({
  version: z.number(),
  description: z.string(),
  cases: z.array(caseSchema).min(1),
});

export type OutcomeCase = z.infer<typeof caseSchema>;

export const OUTCOME_DATASET_PATH = resolve(
  import.meta.dirname,
  "../../../../../docs/fixtures/conversation-outcome-v1.json",
);

export function loadOutcomeDataset(
  path: string = OUTCOME_DATASET_PATH,
): OutcomeCase[] {
  return datasetSchema.parse(JSON.parse(readFileSync(path, "utf8"))).cases;
}

/** The signals the job would load for this case. */
export function caseSignals(item: OutcomeCase): OutcomeSignals {
  return {
    ...item.signals,
    lastReplyRefused: lastReplyRefused(item.transcript),
  };
}

export interface OutcomePrediction {
  id: string;
  language: "ar" | "en";
  label: ConversationOutcome;
  /** Null when the extraction call failed. */
  predicted: ConversationOutcome | null;
}

/** Runs every case through the extraction and the outcome rules. */
export async function runOutcomeEval(
  cases: OutcomeCase[],
  model: LanguageModel,
): Promise<OutcomePrediction[]> {
  const predictions: OutcomePrediction[] = [];
  for (const item of cases) {
    const result = await extractConversationAnalysis({
      model,
      language: item.language,
      fields: [],
      transcript: item.transcript,
    });
    predictions.push({
      id: item.id,
      language: item.language,
      label: item.label,
      predicted: result.ok
        ? deriveConversationOutcome({
            model: result.analysis.outcome,
            needsFollowUp: result.analysis.needsFollowUp,
            signals: caseSignals(item),
          })
        : null,
    });
  }
  return predictions;
}

export interface OutcomeScore {
  total: number;
  correct: number;
  accuracy: number;
  byLanguage: Record<"ar" | "en", { total: number; accuracy: number }>;
  /** Per label: recall over the cases with that hand label. */
  byLabel: Record<ConversationOutcome, { total: number; accuracy: number }>;
  misses: OutcomePrediction[];
}

const share = (correct: number, total: number) =>
  total === 0 ? 0 : correct / total;

const hit = (row: OutcomePrediction) => row.predicted === row.label;

export function scoreOutcomes(predictions: OutcomePrediction[]): OutcomeScore {
  const group = (rows: OutcomePrediction[]) => ({
    total: rows.length,
    accuracy: share(rows.filter(hit).length, rows.length),
  });
  const correct = predictions.filter(hit).length;
  return {
    total: predictions.length,
    correct,
    accuracy: share(correct, predictions.length),
    byLanguage: {
      ar: group(predictions.filter((row) => row.language === "ar")),
      en: group(predictions.filter((row) => row.language === "en")),
    },
    byLabel: Object.fromEntries(
      CONVERSATION_OUTCOMES.map((outcome) => [
        outcome,
        group(predictions.filter((row) => row.label === outcome)),
      ]),
    ) as OutcomeScore["byLabel"],
    misses: predictions.filter((row) => !hit(row)),
  };
}

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

/** A short plain-text report of a score. */
export function formatOutcomeScore(score: OutcomeScore): string {
  return [
    `Outcome accuracy: ${percent(score.accuracy)} (${score.correct}/${score.total}), target ${percent(OUTCOME_ACCURACY_TARGET)}`,
    `Arabic: ${percent(score.byLanguage.ar.accuracy)} of ${score.byLanguage.ar.total} · English: ${percent(score.byLanguage.en.accuracy)} of ${score.byLanguage.en.total}`,
    ...CONVERSATION_OUTCOMES.map(
      (outcome) =>
        `  ${outcome}: ${percent(score.byLabel[outcome].accuracy)} of ${score.byLabel[outcome].total}`,
    ),
    ...(score.misses.length > 0
      ? [
          "Misses:",
          ...score.misses.map(
            (row) =>
              `  ${row.id}: labelled ${row.label}, got ${row.predicted ?? "error"}`,
          ),
        ]
      : []),
  ].join("\n");
}
