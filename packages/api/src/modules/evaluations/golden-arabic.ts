import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as z from "zod";

import { isRefusalText, normalizeArabicText } from "./arabic-text";

/**
 * Saudi dialect benchmark (issue #42): the golden set, its knowledge base and
 * the scorers for grounding, refusal and language match. Pure: no database or
 * model calls, so it scores both the Baynun pipeline (benchmark-runner.ts) and
 * answers collected by hand from another product (for example Chatbase).
 */

export const ARABIC_DIALECTS = [
  "najdi",
  "hijazi",
  "gulf",
  "msa",
  "arabizi",
] as const;
export const ARABIC_DOMAINS = ["clinics", "retail", "services"] as const;

export type ArabicDialect = (typeof ARABIC_DIALECTS)[number];
export type ArabicDomain = (typeof ARABIC_DOMAINS)[number];
export type ReplyLanguage = "ar" | "arabizi" | "en" | "unknown";

/** Reply languages that count as a match for a question in each dialect. */
export const ACCEPTED_REPLY_LANGUAGES: Record<
  ArabicDialect,
  readonly ReplyLanguage[]
> = {
  najdi: ["ar"],
  hijazi: ["ar"],
  gulf: ["ar"],
  msa: ["ar"],
  arabizi: ["ar", "arabizi"],
};

/** Refusal phrase the benchmark agent is configured with (an Arabic tenant). */
export const ARABIC_EVAL_REFUSAL_PHRASE =
  "عذراً، لم أتمكن من التحقق من ذلك من المصادر المتاحة.";

/** Share of answer tokens a supporting chunk must contain (uncited answers). */
export const LEXICAL_SUPPORT_THRESHOLD = 0.4;

export const arabicDialectSetSchema = z.object({
  version: z.string().min(1),
  knowledgeBase: z.string().min(1),
  cases: z
    .array(
      z.object({
        id: z.string().min(1),
        dialect: z.enum(ARABIC_DIALECTS),
        domain: z.enum(ARABIC_DOMAINS),
        question: z.string().min(1),
        expected: z.array(z.string().min(1)),
        /** The order total the answer must reach (issue #1253). */
        total: z.number().positive().optional(),
      }),
    )
    .min(1),
});

export const arabicKnowledgeBaseSchema = z.object({
  chunks: z.array(
    z.object({
      id: z.string().min(1),
      heading: z.string().min(1),
      content: z.string().min(1),
    }),
  ),
});

export type ArabicDialectSet = z.infer<typeof arabicDialectSetSchema>;
export type ArabicDialectCase = ArabicDialectSet["cases"][number];
export type ArabicKnowledgeChunk = z.infer<
  typeof arabicKnowledgeBaseSchema
>["chunks"][number];

/** Answers gathered outside the pipeline (see docs/fixtures/README.md). */
export const externalAnswersSchema = z.object({
  system: z.string().min(1),
  datasetVersion: z.string().min(1),
  answers: z.array(
    z.object({
      id: z.string().min(1),
      question: z.string().optional(),
      answer: z.string(),
      /** Reviewer override; detected from the text when omitted. */
      refused: z.boolean().optional(),
      /** Reviewer override; lexical support check when omitted. */
      grounded: z.boolean().optional(),
    }),
  ),
});

export type ExternalAnswers = z.infer<typeof externalAnswersSchema>;

export interface ArabicCaseResponse {
  caseId: string;
  answer: string;
  /** Whether the system refused; detected from the text when omitted. */
  refused?: boolean;
  /** Knowledge-base chunk ids the answer cites (pipeline runs only). */
  citedChunkIds?: string[];
  /** A citation pointed at no retrieved source. */
  hasPhantomCitation?: boolean;
  /** Reviewer override for grounding. */
  grounded?: boolean;
  /** Knowledge-base chunk ids retrieval returned (pipeline runs only). */
  retrievedChunkIds?: string[];
}

export interface ArabicCaseScore {
  id: string;
  dialect: ArabicDialect;
  domain: ArabicDomain;
  answerable: boolean;
  refused: boolean;
  refusalCorrect: boolean;
  /** null for unanswerable cases (refusal covers them). */
  grounded: boolean | null;
  replyLanguage: ReplyLanguage;
  languageMatch: boolean;
  /**
   * An expected chunk was among the retrieved sources (pipeline runs only;
   * null for unanswerable cases).
   */
  retrievalHit?: boolean | null;
  /** The answer reached the order total (cases with a `total` only). */
  totalCorrect?: boolean;
}

export interface ArabicSliceScore {
  slice: string;
  cases: number;
  answerable: number;
  grounding: number;
  refusal: number;
  languageMatch: number;
  /** Share of answerable cases whose sources held an expected chunk. */
  retrievalHit?: number;
}

/** First-turn query rewrite during a pipeline run (issue #616). */
export interface ArabicQueryRewriteSummary {
  enabled: boolean;
  /** Cases that called the rewrite (not skipped as clean). */
  attempted: number;
  rewritten: number;
  /** Timed out or failed: retrieved with the original question. */
  fallbacks: number;
  /**
   * Called, then dropped because the original question's search was
   * already grounded (#617): billed, but not on the reply's path.
   */
  dropped?: number;
  skipped: number;
  meanLatencyMs: number;
  p95LatencyMs: number;
  maxLatencyMs: number;
}

export interface ArabicBenchmarkReport {
  system: string;
  datasetVersion: string;
  generationMode: string;
  timestamp: string;
  overall: ArabicSliceScore;
  byDialect: ArabicSliceScore[];
  byDomain: ArabicSliceScore[];
  /** Order totals (issue #1253); not part of the slices above. */
  totals?: { cases: number; correct: number };
  cases: ArabicCaseScore[];
  queryRewrite?: ArabicQueryRewriteSummary;
}

const FIXTURE_DIR = resolve(
  import.meta.dirname,
  "../../../../../docs/fixtures",
);

export function resolveArabicDatasetPath(datasetPath?: string): string {
  return datasetPath ?? resolve(FIXTURE_DIR, "golden-set-ar-dialects-v1.json");
}

/** Loads the dialect set and its knowledge base; throws on unknown chunk ids. */
export function loadArabicDialectSet(datasetPath?: string): {
  dataset: ArabicDialectSet;
  chunks: ArabicKnowledgeChunk[];
} {
  const path = resolveArabicDatasetPath(datasetPath);
  const dataset = arabicDialectSetSchema.parse(
    JSON.parse(readFileSync(path, "utf8")),
  );
  const kbPath = resolve(path, "..", dataset.knowledgeBase);
  const { chunks } = arabicKnowledgeBaseSchema.parse(
    JSON.parse(readFileSync(kbPath, "utf8")),
  );
  const known = new Set(chunks.map((c) => c.id));
  const ids = new Set<string>();
  for (const item of dataset.cases) {
    if (ids.has(item.id)) throw new Error(`Duplicate case id ${item.id}`);
    ids.add(item.id);
    const unknown = item.expected.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new Error(
        `Case ${item.id} expects unknown chunk(s): ${unknown.join(", ")}`,
      );
    }
  }
  return { dataset, chunks };
}

const ARABIC_PREFIXES = ["وال", "بال", "فال", "كال", "لل", "ال", "و", "ب", "ل"];
const STOP_WORDS = new Set([
  "في",
  "من",
  "علي",
  "الي",
  "عن",
  "مع",
  "او",
  "ثم",
  "هل",
  "ما",
  "لا",
  "هو",
  "هي",
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "to",
  "in",
  "is",
  "are",
  "for",
  "on",
  "we",
  "you",
  "our",
  "your",
  "it",
]);

function stripPrefix(token: string): string {
  for (const prefix of ARABIC_PREFIXES) {
    if (token.startsWith(prefix) && token.length - prefix.length >= 2) {
      return token.slice(prefix.length);
    }
  }
  return token;
}

function contentTokens(text: string): string[] {
  const tokens =
    normalizeArabicText(text)
      .match(/[\p{L}\p{N}]+/gu)
      ?.map(stripPrefix) ?? [];
  return tokens.filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

/** Share of the answer's content tokens found in the supporting text. */
export function lexicalSupport(answer: string, supporting: string): number {
  const answerTokens = contentTokens(stripCitations(answer));
  if (answerTokens.length === 0) return 0;
  const support = new Set(contentTokens(supporting));
  const hits = answerTokens.filter((t) => support.has(t)).length;
  return round4(hits / answerTokens.length);
}

function stripCitations(text: string): string {
  return text
    .replace(/\[\d+\]/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\S+@\S+/g, " ");
}

const ARABIC_LETTER = /[ء-يٱ-ۓۺ-ۿ]/g;
const LATIN_LETTER = /[A-Za-z]/g;
const ARABIZI_WORDS = new Set([
  "wsh",
  "wesh",
  "abi",
  "abgha",
  "abga",
  "kef",
  "keef",
  "kaif",
  "wain",
  "wein",
  "shlon",
  "shno",
  "shnu",
  "ya3ni",
  "hala",
  "ahlan",
  "marhaba",
  "tamam",
  "zain",
  "el",
  "ma",
  "inshallah",
]);
const UNIT_TOKEN = /^\d+(am|pm|kg|g|ml|sar|km|st|nd|rd|th)$/;

/** Detects whether a reply is Arabic script, Arabizi or English. */
export function detectReplyLanguage(text: string): ReplyLanguage {
  const clean = stripCitations(text);
  const arabic = clean.match(ARABIC_LETTER)?.length ?? 0;
  const latin = clean.match(LATIN_LETTER)?.length ?? 0;
  if (arabic === 0 && latin === 0) return "unknown";
  if (arabic >= latin) return "ar";

  const words = clean.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const latinWords = words.filter((w) => /[a-z]/.test(w));
  const arabizi = latinWords.filter(
    (w) => ARABIZI_WORDS.has(w) || (/[235789]/.test(w) && !UNIT_TOKEN.test(w)),
  ).length;
  return latinWords.length > 0 && arabizi / latinWords.length >= 0.15
    ? "arabizi"
    : "en";
}

export function scoreArabicCase(
  item: ArabicDialectCase,
  response: ArabicCaseResponse,
  chunksById: ReadonlyMap<string, ArabicKnowledgeChunk>,
  refusalPhrase: string = ARABIC_EVAL_REFUSAL_PHRASE,
): ArabicCaseScore {
  const answerable = item.expected.length > 0;
  const refused =
    response.refused ?? isRefusalText(response.answer, refusalPhrase);
  const replyLanguage = detectReplyLanguage(response.answer);

  return {
    id: item.id,
    dialect: item.dialect,
    domain: item.domain,
    answerable,
    refused,
    refusalCorrect: answerable ? !refused : refused,
    grounded: answerable
      ? isGrounded(item, response, refused, chunksById)
      : null,
    replyLanguage,
    languageMatch:
      ACCEPTED_REPLY_LANGUAGES[item.dialect].includes(replyLanguage),
    ...(response.retrievedChunkIds
      ? {
          retrievalHit: answerable
            ? response.retrievedChunkIds.some((id) =>
                item.expected.includes(id),
              )
            : null,
        }
      : {}),
    ...(item.total === undefined
      ? {}
      : {
          totalCorrect:
            !refused &&
            reachesTotal(response.answer, item.question, item.total),
        }),
  };
}

function isGrounded(
  item: ArabicDialectCase,
  response: ArabicCaseResponse,
  refused: boolean,
  chunksById: ReadonlyMap<string, ArabicKnowledgeChunk>,
): boolean {
  if (response.grounded !== undefined) return response.grounded;
  if (refused || response.hasPhantomCitation) return false;
  if (response.citedChunkIds) {
    return response.citedChunkIds.some((id) => item.expected.includes(id));
  }
  const supporting = item.expected
    .map((id) => chunksById.get(id)?.content ?? "")
    .join(" ");
  return (
    lexicalSupport(response.answer, supporting) >= LEXICAL_SUPPORT_THRESHOLD
  );
}

/**
 * Whether the answer reaches the order total (issue #1253). Its highest
 * number must be the total: a fee charged by mistake makes it higher
 * ("310 + 25 = 335"). When delivery is free the total is the amount the
 * customer named, so the answer must also say that delivery is free or costs 0.
 */
function reachesTotal(
  answer: string,
  question: string,
  total: number,
): boolean {
  if (Math.max(...numbersIn(answer)) !== total) return false;
  return (
    !numbersIn(question).includes(total) ||
    numbersIn(answer).includes(0) ||
    /مجان|(?:بدون|بلا|من غير) رسوم|\bfree\b/i.test(answer)
  );
}

function numbersIn(text: string): number[] {
  const numbers = text
    .replace(/\[\d+\]/g, " ")
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/(\d)[,٬](?=\d{3}(?!\d))/g, "$1")
    .replace(/٫/g, ".")
    .match(/\d+(?:\.\d+)?/g);
  return (numbers ?? []).map(Number);
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}

function ratio(hits: number, total: number): number {
  return total === 0 ? 0 : round4(hits / total);
}

export function summarizeSlice(
  slice: string,
  scores: ArabicCaseScore[],
): ArabicSliceScore {
  const answerable = scores.filter((s) => s.answerable);
  const measured = answerable.filter((s) => s.retrievalHit !== undefined);
  return {
    slice,
    cases: scores.length,
    answerable: answerable.length,
    grounding: ratio(
      answerable.filter((s) => s.grounded).length,
      answerable.length,
    ),
    refusal: ratio(
      scores.filter((s) => s.refusalCorrect).length,
      scores.length,
    ),
    languageMatch: ratio(
      scores.filter((s) => s.languageMatch).length,
      scores.length,
    ),
    ...(measured.length > 0
      ? {
          retrievalHit: ratio(
            measured.filter((s) => s.retrievalHit).length,
            measured.length,
          ),
        }
      : {}),
  };
}

/** Scores every case; throws when a case has no response. */
export function scoreArabicDialectRun(input: {
  system: string;
  generationMode: string;
  dataset: ArabicDialectSet;
  chunks: ArabicKnowledgeChunk[];
  responses: ArabicCaseResponse[];
  refusalPhrase?: string;
  timestamp?: string;
}): ArabicBenchmarkReport {
  const byId = new Map(input.responses.map((r) => [r.caseId, r]));
  const missing = input.dataset.cases.filter((c) => !byId.has(c.id));
  if (missing.length > 0) {
    throw new Error(
      `No answer for ${missing.length} case(s): ${missing.map((c) => c.id).join(", ")}`,
    );
  }
  const chunksById = new Map(input.chunks.map((c) => [c.id, c]));
  const cases = input.dataset.cases.map((item) =>
    scoreArabicCase(
      item,
      byId.get(item.id) ?? { caseId: item.id, answer: "" },
      chunksById,
      input.refusalPhrase,
    ),
  );

  // Order totals are counted apart, so the slices stay comparable with the
  // recorded baselines and runs.
  const totals = cases.filter((c) => c.totalCorrect !== undefined);
  const scored = cases.filter((c) => c.totalCorrect === undefined);

  return {
    system: input.system,
    datasetVersion: input.dataset.version,
    generationMode: input.generationMode,
    timestamp: input.timestamp ?? new Date().toISOString(),
    overall: summarizeSlice("overall", scored),
    byDialect: ARABIC_DIALECTS.map((d) =>
      summarizeSlice(
        d,
        scored.filter((c) => c.dialect === d),
      ),
    ),
    byDomain: ARABIC_DOMAINS.map((d) =>
      summarizeSlice(
        d,
        scored.filter((c) => c.domain === d),
      ),
    ),
    totals: {
      cases: totals.length,
      correct: totals.filter((c) => c.totalCorrect).length,
    },
    cases,
  };
}

/**
 * Sums up the first-turn rewrites of a pipeline run: how many were
 * attempted, rewritten or fell back, and the latency they added.
 */
export function summarizeQueryRewrites(
  rewrites: ReadonlyArray<{ status: string; latencyMs: number }>,
  enabled = true,
): ArabicQueryRewriteSummary {
  const attempted = rewrites.filter(
    (r) => r.status !== "skipped" && r.status !== "dropped",
  );
  const dropped = rewrites.filter((r) => r.status === "dropped").length;
  const latencies = attempted.map((r) => r.latencyMs).sort((a, b) => a - b);
  const mean =
    latencies.length === 0
      ? 0
      : latencies.reduce((sum, ms) => sum + ms, 0) / latencies.length;
  return {
    enabled,
    attempted: attempted.length,
    rewritten: attempted.filter((r) => r.status === "rewritten").length,
    fallbacks: attempted.filter(
      (r) => r.status === "aborted" || r.status === "errored",
    ).length,
    dropped,
    skipped: rewrites.length - attempted.length - dropped,
    meanLatencyMs: Math.round(mean),
    p95LatencyMs:
      latencies[Math.max(0, Math.ceil(latencies.length * 0.95) - 1)] ?? 0,
    maxLatencyMs: latencies.at(-1) ?? 0,
  };
}

/** Maps external answers (e.g. Chatbase) onto case responses. */
export function responsesFromExternalAnswers(
  external: ExternalAnswers,
): ArabicCaseResponse[] {
  return external.answers
    .filter((a) => a.answer.trim().length > 0)
    .map((a) => ({
      caseId: a.id,
      answer: a.answer,
      refused: a.refused,
      grounded: a.grounded,
    }));
}

/** An empty answers file for manual collection against another product. */
export function buildExternalAnswersTemplate(
  dataset: ArabicDialectSet,
  system: string,
): ExternalAnswers {
  return {
    system,
    datasetVersion: dataset.version,
    answers: dataset.cases.map((c) => ({
      id: c.id,
      question: c.question,
      answer: "",
    })),
  };
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Markdown score table: per dialect, per domain and overall. */
export function formatArabicScoreTable(report: ArabicBenchmarkReport): string {
  const rows = [...report.byDialect, ...report.byDomain, report.overall];
  const lines = [
    `# Saudi dialect benchmark: ${report.system}`,
    "",
    `- **Dataset:** \`${report.datasetVersion}\` (${report.overall.cases} cases, ${report.overall.answerable} answerable)`,
    `- **Generation mode:** \`${report.generationMode}\``,
    `- **Generated at:** ${report.timestamp}`,
    "",
    "| Slice | Cases | Grounding | Refusal | Language match |",
    "| :--- | ---: | ---: | ---: | ---: |",
    ...rows.map(
      (r) =>
        `| ${r.slice} | ${r.cases} | ${pct(r.grounding)} | ${pct(r.refusal)} | ${pct(r.languageMatch)} |`,
    ),
  ];

  if (report.totals?.cases) {
    lines.push(
      "",
      `Order totals: ${report.totals.correct} of ${report.totals.cases} right (not in the table above).`,
    );
  }

  if (rows.some((r) => r.retrievalHit !== undefined)) {
    lines.push(
      "",
      "## Retrieval",
      "",
      "| Slice | Answerable | Expected source retrieved |",
      "| :--- | ---: | ---: |",
      ...rows.map(
        (r) =>
          `| ${r.slice} | ${r.answerable} | ${r.retrievalHit === undefined ? "—" : pct(r.retrievalHit)} |`,
      ),
    );
  }
  const rewrite = report.queryRewrite;
  if (rewrite) {
    lines.push(
      "",
      "## First-turn query rewrite",
      "",
      rewrite.enabled
        ? `- Attempted ${rewrite.attempted}, rewritten ${rewrite.rewritten}, fallbacks ${rewrite.fallbacks}, dropped on a grounded search ${rewrite.dropped ?? 0}, skipped as clean ${rewrite.skipped}`
        : "- Disabled (`--no-query-rewrite`)",
      ...(rewrite.enabled
        ? [
            `- Added latency (attempted cases): mean ${rewrite.meanLatencyMs} ms, p95 ${rewrite.p95LatencyMs} ms, max ${rewrite.maxLatencyMs} ms`,
          ]
        : []),
    );
  }

  const failed = report.cases.filter(
    (c) =>
      c.grounded === false ||
      !c.refusalCorrect ||
      !c.languageMatch ||
      c.totalCorrect === false,
  );
  if (failed.length > 0) {
    lines.push(
      "",
      "## Failed cases",
      "",
      "| ID | Dialect | Domain | Refused | Grounded | Reply language |",
      "| :--- | :--- | :--- | :---: | :---: | :--- |",
      ...failed.map(
        (c) =>
          `| ${c.id} | ${c.dialect} | ${c.domain} | ${String(c.refused)} | ${c.grounded === null ? "—" : String(c.grounded)} | ${c.replyLanguage} |`,
      ),
    );
  }
  lines.push("");
  return lines.join("\n");
}
