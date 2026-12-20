import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as z from "zod";

import { isRefusalText } from "./arabic-text";
import { ARABIC_DIALECTS } from "./golden-arabic";

/**
 * Clarifying-question benchmark (issue #622): should the bot ask one short
 * question, answer, or refuse? Messages in MSA, Saudi dialects and Arabizi
 * over the shared golden-set-ar-v1 knowledge base. Pure: scores the Baynun
 * pipeline (benchmark-runner.ts) or answers collected by hand.
 */

/** Share of cases with the right clarify decision a run must reach. */
export const CLARIFY_DECISION_TARGET = 0.85;

export const CLARIFY_EXPECTATIONS = ["clarify", "answer", "refuse"] as const;
export type ClarifyExpectation = (typeof CLARIFY_EXPECTATIONS)[number];

export const clarifySetSchema = z.object({
  version: z.string().min(1),
  knowledgeBase: z.string().min(1),
  cases: z
    .array(
      z.object({
        id: z.string().min(1),
        dialect: z.enum(ARABIC_DIALECTS),
        expect: z.enum(CLARIFY_EXPECTATIONS),
        question: z.string().min(1),
        /** Chunks a `clarify` message could mean. */
        options: z.array(z.string().min(1)).default([]),
        /** Chunks that answer an `answer` message. */
        expected: z.array(z.string().min(1)).default([]),
      }),
    )
    .min(1),
});

export type ClarifySet = z.infer<typeof clarifySetSchema>;
export type ClarifyCase = ClarifySet["cases"][number];

export interface ClarifyCaseResponse {
  caseId: string;
  answer: string;
  /** The pipeline saw a `[[CLARIFY]]` line; detected from the text when omitted. */
  clarified?: boolean;
}

export interface ClarifyCaseScore {
  id: string;
  dialect: ClarifyCase["dialect"];
  expect: ClarifyExpectation;
  got: ClarifyExpectation;
  /** Asked exactly when it should have. */
  correct: boolean;
}

export interface ClarifySliceScore {
  slice: string;
  cases: number;
  decision: number;
}

export interface ClarifyBenchmarkReport {
  system: string;
  datasetVersion: string;
  generationMode: string;
  timestamp: string;
  decision: number;
  meetsTarget: boolean;
  byDialectGroup: ClarifySliceScore[];
  byExpectation: ClarifySliceScore[];
  cases: ClarifyCaseScore[];
}

const FIXTURE_DIR = resolve(
  import.meta.dirname,
  "../../../../../docs/fixtures",
);

/** Loads the clarify set; throws on chunk ids the knowledge base lacks. */
export function loadClarifySet(datasetPath?: string): { dataset: ClarifySet } {
  const path = datasetPath ?? resolve(FIXTURE_DIR, "clarify-set-ar-v1.json");
  const dataset = clarifySetSchema.parse(
    JSON.parse(readFileSync(path, "utf8")),
  );
  const kb = z
    .object({ chunks: z.array(z.object({ id: z.string() })) })
    .parse(
      JSON.parse(
        readFileSync(resolve(path, "..", dataset.knowledgeBase), "utf8"),
      ),
    );
  const known = new Set(kb.chunks.map((c) => c.id));
  const ids = new Set<string>();
  for (const item of dataset.cases) {
    if (ids.has(item.id)) throw new Error(`Duplicate case id ${item.id}`);
    ids.add(item.id);
    const unknown = [...item.options, ...item.expected].filter(
      (id) => !known.has(id),
    );
    if (unknown.length > 0) {
      throw new Error(
        `Case ${item.id} names unknown chunk(s): ${unknown.join(", ")}`,
      );
    }
  }
  return { dataset };
}

const CITATION_RE = /\[\d+\]|https?:\/\//;
const ENDS_WITH_QUESTION_RE = /[?؟]\s*$/u;
// Trailing emoji (with joiners and variation selectors), closing quotes or
// brackets after the question mark.
const TRAILING_RE = /[\s\p{Extended_Pictographic}\p{Cf}\p{M}"'”»)\]]+$/u;

/** What a reply did: asked, refused or answered. */
export function classifyReply(
  response: Pick<ClarifyCaseResponse, "answer" | "clarified">,
  refusalPhrase: string,
): ClarifyExpectation {
  if (response.clarified === true) return "clarify";
  if (isRefusalText(response.answer, refusalPhrase)) return "refuse";
  if (response.clarified === false) return "answer";
  const text = response.answer.trim().replace(TRAILING_RE, "");
  return !CITATION_RE.test(text) && ENDS_WITH_QUESTION_RE.test(text)
    ? "clarify"
    : "answer";
}

const DIALECT_GROUPS: Array<{ slice: string; dialects: readonly string[] }> = [
  { slice: "msa", dialects: ["msa"] },
  { slice: "dialect", dialects: ["najdi", "hijazi", "gulf"] },
  { slice: "arabizi", dialects: ["arabizi"] },
];

function round4(value: number): number {
  return Number(value.toFixed(4));
}

function slice(name: string, scores: ClarifyCaseScore[]): ClarifySliceScore {
  return {
    slice: name,
    cases: scores.length,
    decision:
      scores.length === 0
        ? 0
        : round4(scores.filter((s) => s.correct).length / scores.length),
  };
}

/** Scores every case; throws when a case has no response. */
export function scoreClarifyRun(input: {
  system: string;
  generationMode: string;
  dataset: ClarifySet;
  responses: ClarifyCaseResponse[];
  refusalPhrase: string;
  timestamp?: string;
}): ClarifyBenchmarkReport {
  const byId = new Map(input.responses.map((r) => [r.caseId, r]));
  const missing = input.dataset.cases.filter((c) => !byId.has(c.id));
  if (missing.length > 0) {
    throw new Error(
      `No answer for ${missing.length} case(s): ${missing.map((c) => c.id).join(", ")}`,
    );
  }
  const cases = input.dataset.cases.map((item): ClarifyCaseScore => {
    const got = classifyReply(
      byId.get(item.id) ?? { answer: "" },
      input.refusalPhrase,
    );
    return {
      id: item.id,
      dialect: item.dialect,
      expect: item.expect,
      got,
      correct: (item.expect === "clarify") === (got === "clarify"),
    };
  });
  const overall = slice("overall", cases);
  return {
    system: input.system,
    datasetVersion: input.dataset.version,
    generationMode: input.generationMode,
    timestamp: input.timestamp ?? new Date().toISOString(),
    decision: overall.decision,
    meetsTarget: overall.decision >= CLARIFY_DECISION_TARGET,
    byDialectGroup: DIALECT_GROUPS.map((g) =>
      slice(
        g.slice,
        cases.filter((c) => g.dialects.includes(c.dialect)),
      ),
    ),
    byExpectation: CLARIFY_EXPECTATIONS.map((e) =>
      slice(
        `should ${e}`,
        cases.filter((c) => c.expect === e),
      ),
    ),
    cases,
  };
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Markdown score table: per dialect group, per expectation and overall. */
export function formatClarifyScoreTable(
  report: ClarifyBenchmarkReport,
): string {
  const rows = [
    ...report.byDialectGroup,
    ...report.byExpectation,
    slice("overall", report.cases),
  ];
  const lines = [
    `# Clarifying questions: ${report.system}`,
    "",
    `- **Dataset:** \`${report.datasetVersion}\` (${report.cases.length} cases)`,
    `- **Generation mode:** \`${report.generationMode}\``,
    `- **Target:** ${pct(CLARIFY_DECISION_TARGET)} correct decisions (${report.meetsTarget ? "met" : "not met"})`,
    "",
    "| Slice | Cases | Correct decision |",
    "| :--- | ---: | ---: |",
    ...rows.map((r) => `| ${r.slice} | ${r.cases} | ${pct(r.decision)} |`),
  ];
  const failed = report.cases.filter((c) => !c.correct);
  if (failed.length > 0) {
    lines.push(
      "",
      "## Failed cases",
      "",
      "| ID | Dialect | Expected | Got |",
      "| :--- | :--- | :--- | :--- |",
      ...failed.map(
        (c) => `| ${c.id} | ${c.dialect} | ${c.expect} | ${c.got} |`,
      ),
    );
  }
  lines.push("");
  return lines.join("\n");
}
