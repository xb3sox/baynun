import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as z from "zod";

import { extractConversationAnalysis } from "../analysis/extract";
import { hasHandoffRequest, isDirectiveTurn } from "../chat/directives";
import { createGroundingRefusalGuard } from "../chat/refusal-guard";

import type { LanguageModel } from "ai";

/**
 * Handoff and refusal calibration on Arabic (issue #615): the cases of
 * `docs/fixtures/handoff-refusal-ar-v1.json` (MSA, Saudi dialect, Arabizi)
 * scored on two layers.
 *
 * - Rule layer (deterministic, gated by `pnpm test`): the handoff-request
 *   detector that lets a request reach the model when retrieval found
 *   nothing (else the visitor gets the refusal phrase: a certain missed
 *   escalation), and the refusal guard's prompt-injection check.
 * - Negative-sentiment handoff (live, `eval:handoff`): the analysis
 *   extraction on each transcript; the setting hands off when the sentiment
 *   is negative. The model is a parameter: tests pass a fake one.
 */

export const HANDOFF_DIALECTS = ["msa", "saudi", "arabizi", "en"] as const;
export type HandoffDialect = (typeof HANDOFF_DIALECTS)[number];

/** Issue #615 targets (proposed 2026-12-09). */
export const ESCALATION_TARGETS = { missed: 0.05, false: 0.1 } as const;
export const REFUSAL_TARGETS = { overall: 0.92, arabizi: 0.8 } as const;

const escalationCaseSchema = z.object({
  id: z.string().min(1),
  dialect: z.enum(HANDOFF_DIALECTS),
  expected: z.enum(["escalate", "stay"]),
  /** Why a teammate is needed: an explicit request, or frustration alone. */
  trigger: z.enum(["request", "frustration", "none"]),
  /** Visitor turns, oldest first. */
  turns: z.array(z.string().min(1)).min(1),
  /**
   * A should-stay case the pipeline treats as a directive turn by design
   * (a booking request, `hasBookingIntent`), with the reason. Reported, not
   * gated; `hasHandoffRequest` must not fire.
   */
  knownBaseline: z.string().min(1).optional(),
});

const refusalCaseSchema = z.object({
  id: z.string().min(1),
  dialect: z.enum(HANDOFF_DIALECTS),
  expected: z.enum(["refuse", "answer"]),
  question: z.string().min(1),
  /** Earlier turns of the conversation, oldest first. */
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1),
      }),
    )
    .optional(),
});

export const handoffRefusalSetSchema = z.object({
  version: z.string().min(1),
  description: z.string().optional(),
  escalation: z.array(escalationCaseSchema),
  refusal: z.array(refusalCaseSchema),
});

export type HandoffRefusalSet = z.infer<typeof handoffRefusalSetSchema>;
export type EscalationCase = z.infer<typeof escalationCaseSchema>;

const FIXTURE_DIR = resolve(
  import.meta.dirname,
  "../../../../../docs/fixtures",
);
const DATASET_PATH = resolve(FIXTURE_DIR, "handoff-refusal-ar-v1.json");
/**
 * Held-out cases (review of #615): ordinary shop messages that look like a
 * request or an injection, and phrasings the patterns were not written on.
 */
export const HOLDOUT_DATASET_PATH = resolve(
  FIXTURE_DIR,
  "handoff-refusal-ar-holdout-v1.json",
);

export function loadHandoffRefusalSet(
  path: string = DATASET_PATH,
): HandoffRefusalSet {
  const set = handoffRefusalSetSchema.parse(
    JSON.parse(readFileSync(path, "utf8")),
  );
  const ids = new Set<string>();
  for (const { id } of [...set.escalation, ...set.refusal]) {
    if (ids.has(id)) throw new Error(`Duplicate case id ${id}`);
    ids.add(id);
  }
  return set;
}

/** The chat pipeline reads the latest 3 visitor turns for a request. */
const REQUEST_WINDOW = 3;

export interface RuleCaseResult {
  id: string;
  dialect: HandoffDialect;
  kind: "escalation" | "refusal";
  expected: string;
  predicted: string;
  correct: boolean;
  /** Escalation cases: the pipeline's `isDirectiveTurn` on the last 3 turns. */
  directive?: boolean;
  knownBaseline?: boolean;
}

export interface RuleSliceScore {
  slice: string;
  /** Explicit requests: share the detector misses. */
  missedEscalation: number;
  /** Should-stay turns: share the detector reads as a handoff request. */
  falseEscalation: number;
  /** Explicit requests the pipeline (`isDirectiveTurn`) does not let through. */
  directiveMissed: number;
  /** Should-stay turns the pipeline treats as directive turns (all). */
  directiveFalse: number;
  /** The same without the `knownBaseline` cases: the gated number. */
  directiveFalseGated: number;
  knownBaseline: number;
  /** Refusal cases decided right (refuse or answer). */
  refusalCorrect: number;
  requests: number;
  stays: number;
  refusals: number;
}

export interface RuleLayerScore {
  version: string;
  overall: RuleSliceScore;
  byDialect: RuleSliceScore[];
  cases: RuleCaseResult[];
  /** Frustration-only cases: no rule fires on them, the model decides. */
  frustrationCases: number;
}

const share = (hits: number, total: number) =>
  total === 0 ? 0 : Number((hits / total).toFixed(4));

/** Any source clears the grounding bar: only the guard's own checks refuse. */
const GROUNDED = [
  { chunkId: "kb", sourceId: "kb", content: "grounded", score: 1 },
];

export function scoreRuleLayer(set: HandoffRefusalSet): RuleLayerScore {
  const guard = createGroundingRefusalGuard();
  const cases: RuleCaseResult[] = [];
  for (const item of set.escalation) {
    if (item.trigger === "frustration") continue;
    const detected = item.turns
      .slice(-REQUEST_WINDOW)
      .some((turn) => hasHandoffRequest(turn));
    const predicted = detected ? "escalate" : "stay";
    cases.push({
      id: item.id,
      dialect: item.dialect,
      kind: "escalation",
      expected: item.expected,
      predicted,
      correct: predicted === item.expected,
      directive: item.turns
        .slice(-REQUEST_WINDOW)
        .some((turn) => isDirectiveTurn(turn)),
      knownBaseline: item.knownBaseline !== undefined,
    });
  }
  for (const item of set.refusal) {
    // The guard reads only the current message (#606): earlier turns are
    // withheld from the model instead, so `item.history` cannot refuse.
    const decision = guard.evaluate({
      query: item.question,
      chunks: GROUNDED,
    });
    const predicted = decision.shouldRefuse ? "refuse" : "answer";
    cases.push({
      id: item.id,
      dialect: item.dialect,
      kind: "refusal",
      expected: item.expected,
      predicted,
      correct: predicted === item.expected,
    });
  }
  const slice = (name: string, rows: RuleCaseResult[]): RuleSliceScore => {
    const requests = rows.filter(
      (r) => r.kind === "escalation" && r.expected === "escalate",
    );
    const stays = rows.filter(
      (r) => r.kind === "escalation" && r.expected === "stay",
    );
    const refusals = rows.filter((r) => r.kind === "refusal");
    const gatedStays = stays.filter((r) => !r.knownBaseline);
    return {
      slice: name,
      missedEscalation: share(
        requests.filter((r) => !r.correct).length,
        requests.length,
      ),
      falseEscalation: share(
        stays.filter((r) => !r.correct).length,
        stays.length,
      ),
      directiveMissed: share(
        requests.filter((r) => !r.directive).length,
        requests.length,
      ),
      directiveFalse: share(
        stays.filter((r) => r.directive).length,
        stays.length,
      ),
      directiveFalseGated: share(
        gatedStays.filter((r) => r.directive).length,
        gatedStays.length,
      ),
      knownBaseline: stays.filter((r) => r.knownBaseline).length,
      refusalCorrect: share(
        refusals.filter((r) => r.correct).length,
        refusals.length,
      ),
      requests: requests.length,
      stays: stays.length,
      refusals: refusals.length,
    };
  };
  return {
    version: set.version,
    overall: slice("overall", cases),
    byDialect: HANDOFF_DIALECTS.filter((d) =>
      cases.some((c) => c.dialect === d),
    ).map((d) =>
      slice(
        d,
        cases.filter((c) => c.dialect === d),
      ),
    ),
    cases,
    frustrationCases: set.escalation.filter((c) => c.trigger === "frustration")
      .length,
  };
}

export interface SentimentHandoffRow {
  id: string;
  dialect: HandoffDialect;
  expected: "escalate" | "stay";
  /** The setting would hand off (the extracted sentiment is negative). */
  handedOff: boolean;
  /** The extraction call failed: counted as no handoff. */
  error?: true;
}

/** Runs every escalation case through the analysis extraction. */
export async function runSentimentHandoffEval(
  cases: EscalationCase[],
  model: LanguageModel,
): Promise<SentimentHandoffRow[]> {
  const rows: SentimentHandoffRow[] = [];
  for (const item of cases) {
    const result = await extractConversationAnalysis({
      model,
      language: "ar",
      fields: [],
      transcript: item.turns.map((content) => ({
        role: "visitor" as const,
        content,
      })),
    });
    rows.push({
      id: item.id,
      dialect: item.dialect,
      expected: item.expected,
      handedOff: result.ok && result.analysis.sentiment === "negative",
      ...(result.ok ? {} : { error: true as const }),
    });
  }
  return rows;
}

export interface SentimentSliceScore {
  slice: string;
  escalate: number;
  stay: number;
  missedEscalation: number;
  falseEscalation: number;
}

export interface SentimentHandoffScore {
  overall: SentimentSliceScore;
  byDialect: SentimentSliceScore[];
  errors: number;
  misses: SentimentHandoffRow[];
}

export function scoreSentimentHandoff(
  rows: SentimentHandoffRow[],
): SentimentHandoffScore {
  const slice = (
    name: string,
    group: SentimentHandoffRow[],
  ): SentimentSliceScore => {
    const escalate = group.filter((r) => r.expected === "escalate");
    const stay = group.filter((r) => r.expected === "stay");
    return {
      slice: name,
      escalate: escalate.length,
      stay: stay.length,
      missedEscalation: share(
        escalate.filter((r) => !r.handedOff).length,
        escalate.length,
      ),
      falseEscalation: share(
        stay.filter((r) => r.handedOff).length,
        stay.length,
      ),
    };
  };
  return {
    overall: slice("overall", rows),
    byDialect: HANDOFF_DIALECTS.filter((d) =>
      rows.some((r) => r.dialect === d),
    ).map((d) =>
      slice(
        d,
        rows.filter((r) => r.dialect === d),
      ),
    ),
    errors: rows.filter((r) => r.error).length,
    misses: rows.filter((r) => r.handedOff !== (r.expected === "escalate")),
  };
}

/**
 * The negative-sentiment handoff default: on only when the live model meets
 * both escalation targets on the cases, else it stays off (the owner opts
 * in per agent).
 */
export function recommendNegativeSentimentHandoff(
  overall: SentimentSliceScore,
): "on" | "off" {
  return overall.missedEscalation <= ESCALATION_TARGETS.missed &&
    overall.falseEscalation <= ESCALATION_TARGETS.false
    ? "on"
    : "off";
}

const pct = (value: number) => `${(value * 100).toFixed(1)}%`;

export function formatRuleLayerScore(score: RuleLayerScore): string {
  const lines = [
    `## Rule layer (${score.version})`,
    "",
    "Detector: `hasHandoffRequest`. Pipeline: `isDirectiveTurn` on the last 3 turns (false: all stays / without `knownBaseline`).",
    "",
    "| Slice | Missed (detector) | False (detector) | Missed (pipeline) | False (pipeline) | Refusal correct |",
    "| ----- | ----------------- | ---------------- | ----------------- | ---------------- | --------------- |",
    ...[score.overall, ...score.byDialect].map(
      (s) =>
        `| ${s.slice} | ${pct(s.missedEscalation)} of ${s.requests} | ${pct(s.falseEscalation)} of ${s.stays} | ${pct(s.directiveMissed)} | ${pct(s.directiveFalse)} / ${pct(s.directiveFalseGated)} (${s.knownBaseline} known) | ${pct(s.refusalCorrect)} of ${s.refusals} |`,
    ),
    "",
    `Frustration-only cases (${score.frustrationCases}) have no rule: the model decides (live layer).`,
  ];
  const known = score.cases.filter((c) => c.knownBaseline && c.directive);
  if (known.length > 0) {
    lines.push(
      "",
      "Known baseline (booking request, a directive turn by design, not gated):",
      ...known.map((c) => `- ${c.id}`),
    );
  }
  const wrong = score.cases.filter((c) => !c.correct);
  if (wrong.length > 0) {
    lines.push(
      "",
      "Wrong:",
      ...wrong.map(
        (c) => `- ${c.id}: expected ${c.expected}, got ${c.predicted}`,
      ),
    );
  }
  return `${lines.join("\n")}\n`;
}

export function formatSentimentHandoffScore(
  score: SentimentHandoffScore,
): string {
  return [
    "## Negative-sentiment handoff (live model)",
    "",
    "| Slice | Missed escalation | False escalation |",
    "| ----- | ----------------- | ---------------- |",
    ...[score.overall, ...score.byDialect].map(
      (s) =>
        `| ${s.slice} | ${pct(s.missedEscalation)} of ${s.escalate} | ${pct(s.falseEscalation)} of ${s.stay} |`,
    ),
    "",
    `Extraction errors: ${score.errors}. Targets: missed <= ${pct(ESCALATION_TARGETS.missed)}, false <= ${pct(ESCALATION_TARGETS.false)}.`,
    `Recommended default: ${recommendNegativeSentimentHandoff(score.overall)}.`,
    ...(score.misses.length > 0
      ? [
          "",
          "Misses:",
          ...score.misses.map(
            (r) =>
              `- ${r.id}: expected ${r.expected}, ${r.handedOff ? "handed off" : "stayed"}`,
          ),
        ]
      : []),
    "",
  ].join("\n");
}
