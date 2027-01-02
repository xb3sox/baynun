import { generateText } from "ai";

import { logger } from "@workspace/shared/logger";

import { reportModelFailure } from "../ai/outage";
import { aiConfig, isChatLive, resolveLanguageModel } from "../ai/provider";
import { screenRetrievedChunks } from "./injection-guard";
import { calculateModelCostUsd, estimateTokens } from "./model-gateway";
import { estimateChatPromptTokens } from "./prompt-budget";
import { hasGroundedChunks } from "./refusal-guard";

import type { VectorSearchResult } from "../core/contracts";
import type { RetrievalOutput } from "../retrieval/retrieval-service";

/**
 * First-turn query rewrite (issue #616). A first message with Arabizi,
 * dialect, typos or several questions is restated before retrieval, so the
 * search sees clean queries (one per question). Cheap checks decide first:
 * a clean query costs no model call and no latency. The rewrite only feeds
 * retrieval; the model still answers the visitor's own words.
 */

export type QueryRewriteReason = "arabizi" | "dialect" | "multi_part" | "typo";

export type QueryRewriteStatus =
  | "skipped"
  | "rewritten"
  | "unchanged"
  | "aborted"
  | "errored";

export interface FirstTurnRewrite {
  /** Queries to retrieve for: the original, then each rewritten part. */
  queries: string[];
  status: QueryRewriteStatus;
  reasons: QueryRewriteReason[];
  /** Time the rewrite added to the turn (0 when skipped). */
  latencyMs: number;
  /** The rewrite model, when one was called. */
  model?: string;
  promptTokens: number;
  completionTokens: number;
}

export interface RewriteUsage {
  model: string;
  status: "completed" | "aborted" | "errored";
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
}

/** Most sources a merged multi-query retrieval keeps. */
export const MAX_MERGED_SOURCES = 8;
/** Output cap of the rewrite call: a few short questions. */
const REWRITE_MAX_OUTPUT_TOKENS = 300;

/** Most questions one message is split into. */
export const MAX_REWRITE_PARTS = 3;
const MAX_PART_LENGTH = 300;

const ARABIC_LETTER = /[؀-ۿ]/;
/** A digit standing for an Arabic letter inside a Latin word (3=ع, 7=ح). */
const ARABIZI_DIGIT_WORD = /[a-z][235679]|[235679][a-z]|[a-z]8[a-z]/;
/** Latin tokens with digits that are not Arabizi (units, products). */
const LATIN_DIGIT_TERMS =
  /^(?:\d+(?:am|pm|s|k|m|g|gb|mb|tb|kg|ml|l|mm|cm|km|x|h|hrs?|mins?|yrs?|sar|usd|aed)|\d*(?:1st|2nd|3rd|\dth)|[a-z]{1,3}\d{1,4}|b2b|b2c|3d|2d|4g|5g|4k|8k|mp3|mp4|h2o|co2)$/;
/** Arabizi function words (Latin spellings of common Arabic words). */
const ARABIZI_WORDS = new Set([
  "el",
  "al",
  "wsh",
  "wesh",
  "ish",
  "eish",
  "esh",
  "kam",
  "kem",
  "abi",
  "abgha",
  "abga",
  "abgh",
  "ana",
  "enta",
  "inta",
  "ento",
  "3nd",
  "3ndkm",
  "fe",
  "fi",
  "mn",
  "bl",
  "bel",
  "hal",
  "wain",
  "wen",
  "wein",
  "feen",
  "fen",
  "kef",
  "kaif",
  "keef",
  "shlon",
  "shlonak",
  "mta",
  "meta",
  "emta",
  "msh",
  "mish",
  "lesh",
  "leish",
  "ya3ni",
  "bs",
  "bas",
  "wala",
  "agdar",
  "a8dar",
  "ygdar",
  "mafi",
  "fih",
  "feh",
]);
/**
 * Saudi and Gulf dialect words (after normalizeForMatch) that MSA does not
 * use: Najdi, Hijazi and Gulf question words, "I want", "now", "yours". MSA homographs ("ولا", "حق", "يصير") are left out.
 */
const DIALECT_WORDS = new Set([
  "ايش",
  "ايه",
  "وش",
  "وشو",
  "وشلون",
  "شلون",
  "شنو",
  "شكثر",
  "شقد",
  "شسوي",
  "فين",
  "وين",
  "ليش",
  "ليه",
  "ابغي",
  "ابغا",
  "ابي",
  "نبي",
  "تبي",
  "بغيت",
  "ودي",
  "دحين",
  "ذحين",
  "الحين",
  "للحين",
  "كدا",
  "حقكم",
  "حقتنا",
  "حقي",
  "عشان",
  "علشان",
  "تسوون",
  "تسووا",
  "اسوي",
  "يسوي",
  "وايد",
  "ينفع",
  "لحد",
  "زين",
  "ابا",
  "ببلاش",
  "باجر",
  "مسكر",
]);
/** Words that are dialect only as part of a phrase ("ولا لأ" = or not). */
const DIALECT_PHRASES = [/ولا (?:لا|لأ)/];
/** Three or more of the same letter, or the Arabic elongation mark. */
const ELONGATION = /(\p{L})\1{2,}/u;
const TATWEEL = /ـ/;

function normalizeForMatch(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .toLowerCase();
}

function wordsOf(text: string): string[] {
  return text
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

/** Whether `word` is a URL, email or handle (repeated letters are normal). */
function isAddressLike(token: string): boolean {
  return /[@/]|\.\w/.test(token);
}

export function isArabizi(text: string): boolean {
  if (ARABIC_LETTER.test(text)) return false;
  const words = wordsOf(text.toLowerCase());
  const digitWords = words.filter(
    (w) => ARABIZI_DIGIT_WORD.test(w) && !LATIN_DIGIT_TERMS.test(w),
  ).length;
  const functionWords = words.filter((w) => ARABIZI_WORDS.has(w)).length;
  // Two signals: a digit-for-letter word counts double.
  return digitWords * 2 + functionWords >= 3;
}

function hasDialect(text: string): boolean {
  if (!ARABIC_LETTER.test(text)) return false;
  const normalized = normalizeForMatch(text);
  if (DIALECT_PHRASES.some((p) => p.test(normalized))) return true;
  return wordsOf(normalized).some((w) => {
    if (DIALECT_WORDS.has(w)) return true;
    // A conjunction or preposition prefix: "وإيش", "بكدا".
    const bare = w.replace(/^[وفب]/, "");
    return bare !== w && DIALECT_WORDS.has(bare);
  });
}

function hasTypo(text: string): boolean {
  if (TATWEEL.test(text)) return true;
  return text
    .split(/\s+/)
    .some((token) => !isAddressLike(token) && ELONGATION.test(token));
}

/**
 * Why a first message needs a rewrite before retrieval; empty when it is
 * clean and goes to retrieval as typed. Cheap and deterministic: it decides
 * whether a model is called at all. Subtle typos in an otherwise clean
 * query are left to the hybrid (lexical + dense) search.
 */
export function detectRewriteReasons(query: string): QueryRewriteReason[] {
  const text = query.trim();
  if (!text) return [];
  const reasons: QueryRewriteReason[] = [];
  if (isArabizi(text)) reasons.push("arabizi");
  if (hasDialect(text)) reasons.push("dialect");
  if (splitQuestionParts(text).length > 1) reasons.push("multi_part");
  if (hasTypo(text)) reasons.push("typo");
  return reasons;
}

/**
 * Splits a message into its questions at question marks (Latin or Arabic).
 * A fragment of fewer than two words stays with the question before it.
 */
export function splitQuestionParts(query: string): string[] {
  const pieces = query
    .split(/(?<=[?؟])\s*/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const parts: string[] = [];
  for (const piece of pieces) {
    const isQuestion = /[?؟]$/.test(piece) && wordsOf(piece).length >= 2;
    const previous = parts.at(-1);
    if (!isQuestion && previous !== undefined) {
      parts[parts.length - 1] = `${previous} ${piece}`;
    } else {
      parts.push(piece);
    }
  }
  return parts.length > 0 ? parts : [query.trim()];
}

/** Removes elongation: tatweel, and letters repeated three or more times. */
function normalizeElongation(text: string): string {
  return text.replace(/ـ/g, "").replace(/(\p{L})\1{2,}/gu, "$1");
}

/** The model's answer as queries: one per line, list markers removed. */
export function parseRewrittenQueries(text: string): string[] {
  const seen = new Set<string>();
  const queries: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cleaned = line
      .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
      .replace(/^["'«“]+|["'»”]+$/g, "")
      .trim()
      .slice(0, MAX_PART_LENGTH);
    const key = cleaned.toLowerCase();
    if (!cleaned || seen.has(key)) continue;
    seen.add(key);
    queries.push(cleaned);
    if (queries.length === MAX_REWRITE_PARTS) break;
  }
  return queries;
}

/**
 * The original first, then the rewritten parts; duplicates dropped. The
 * original keeps its top source, so a rewrite only adds sources and never
 * displaces what the visitor's own words already found.
 */
function withOriginal(parts: string[], query: string): string[] {
  const original = query.trim();
  const rest = parts.filter(
    (p) => p.trim().toLowerCase() !== original.toLowerCase(),
  );
  return [query, ...rest];
}

const REWRITE_SYSTEM = [
  "You turn a customer's first chat message into search queries for a business's knowledge base.",
  "Fix typos. Write Arabizi (Arabic in Latin letters and digits, e.g. 3=ع, 7=ح) in Arabic script.",
  "Restate Arabic dialect as clear Modern Standard Arabic; keep English as English.",
  "Keep product names, places and numbers as written.",
  `If the message asks several things, write each as its own standalone question (at most ${MAX_REWRITE_PARTS}).`,
  "Output only the questions, one per line, with nothing else.",
].join(" ");

/**
 * First-turn rewrite deadline (#617). The original query is searched
 * meanwhile, so a timeout costs the same answer at less time. A follow-up
 * rewrite gets the longer REWRITE_TIMEOUT_MS: its bare words are a poor
 * substitute, so its fallback is the contextual query instead.
 */
export const FIRST_TURN_REWRITE_TIMEOUT_MS = 800;

/**
 * Arabizi first-turn deadline (#933): Latin letters and digits rarely match
 * Arabic sources, so its original search is a poor substitute and the
 * rewrite into Arabic script is worth the wait (pre-#617 p95 about 1.2 s).
 */
export const ARABIZI_REWRITE_TIMEOUT_MS = 2000;

/**
 * Rewrites a first message before retrieval (issue #616). Skipped (no model
 * call, no latency) when the query is clean; offline, only the
 * deterministic steps run (question split, elongation). A live rewrite that
 * times out (FIRST_TURN_REWRITE_TIMEOUT_MS; ARABIZI_REWRITE_TIMEOUT_MS for
 * Arabizi) or fails falls back to the
 * original query.
 * The added latency is logged, and usage goes to `onUsage` as for the
 * multi-turn rewrite.
 */
export async function rewriteFirstTurnQuery(input: {
  query: string;
  /** Public chat: the prompt token budget; over it, no rewrite. */
  tokenBudget?: number;
  timeoutMs?: number;
  /** The visitor's turn: a disconnect stops the rewrite. */
  abortSignal?: AbortSignal;
  onUsage?: (usage: RewriteUsage) => Promise<void>;
}): Promise<FirstTurnRewrite> {
  const { query } = input;
  const reasons = detectRewriteReasons(query);
  const skipped: FirstTurnRewrite = {
    queries: [query],
    status: "skipped",
    reasons,
    latencyMs: 0,
    promptTokens: 0,
    completionTokens: 0,
  };
  if (reasons.length === 0) return skipped;

  const started = Date.now();
  if (!isChatLive()) {
    // Offline: deterministic steps only, never a model.
    const parts = reasons.includes("multi_part")
      ? splitQuestionParts(query)
      : [query];
    const normalized = parts.map((p) =>
      reasons.includes("typo") ? normalizeElongation(p) : p,
    );
    const queries = withOriginal(normalized, query);
    return report({
      ...skipped,
      queries,
      status: queries.length > 1 ? "rewritten" : "unchanged",
      latencyMs: Date.now() - started,
    });
  }

  const model = aiConfig.utilityModel;
  const prompt = `Message: ${query}`;
  if (
    input.tokenBudget !== undefined &&
    estimateChatPromptTokens(REWRITE_SYSTEM, [{ content: prompt }]) >
      input.tokenBudget
  ) {
    return skipped;
  }

  const timeoutMs =
    input.timeoutMs ??
    (reasons.includes("arabizi")
      ? ARABIZI_REWRITE_TIMEOUT_MS
      : FIRST_TURN_REWRITE_TIMEOUT_MS);
  const timeout = input.abortSignal
    ? AbortSignal.any([input.abortSignal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
  let result: FirstTurnRewrite;
  let usageStatus: RewriteUsage["status"];
  try {
    const res = await generateText({
      model: resolveLanguageModel(model),
      system: REWRITE_SYSTEM,
      prompt,
      abortSignal: timeout,
      maxOutputTokens: REWRITE_MAX_OUTPUT_TOKENS,
    });
    const queries = withOriginal(parseRewrittenQueries(res.text), query);
    usageStatus = "completed";
    result = {
      queries,
      status: queries.length > 1 ? "rewritten" : "unchanged",
      reasons,
      latencyMs: Date.now() - started,
      model,
      // Not reported (some compatible endpoints): estimated, as for chat.
      promptTokens:
        res.usage.inputTokens ?? estimateTokens(`${REWRITE_SYSTEM}\n${prompt}`),
      completionTokens: res.usage.outputTokens ?? estimateTokens(res.text),
    };
  } catch (error) {
    // Timed out or failed: the original query; the prompt may be billed.
    usageStatus = timeout.aborted ? "aborted" : "errored";
    // Not waited for: the turn goes on. Its short time limit is no outage.
    if (!timeout.aborted) void reportModelFailure(error, { model });
    result = {
      queries: [query],
      status: usageStatus,
      reasons,
      latencyMs: Date.now() - started,
      model,
      promptTokens: estimateTokens(`${REWRITE_SYSTEM}\n${prompt}`),
      completionTokens: 0,
    };
  }

  if (input.onUsage) {
    // A failed usage write is logged; it never fails the visitor's turn.
    await input
      .onUsage({
        model,
        status: usageStatus,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        estimatedCostUsd: calculateModelCostUsd(
          model,
          result.promptTokens,
          result.completionTokens,
        ),
      })
      .catch((error: unknown) => {
        logger.error({ error }, "Recording query-rewrite usage failed");
      });
  }
  return report(result);
}

/** Logs the added latency and outcome; never the visitor's text. */
function report(rewrite: FirstTurnRewrite): FirstTurnRewrite {
  logger.info(
    {
      status: rewrite.status,
      reasons: rewrite.reasons,
      parts: rewrite.queries.length - 1,
      latencyMs: rewrite.latencyMs,
      model: rewrite.model,
    },
    "First-turn query rewrite",
  );
  return rewrite;
}

/**
 * Merges the retrievals of several queries (the original, then the parts of
 * a multi-part question). The original's whole ranking comes first, so the
 * rewrite never displaces a source the visitor's own words found (and the
 * public prompt budget, which trims from the end, drops them last). Then
 * each part's ranking in turn, duplicates dropped, up to `limit` plus one
 * source per part (at most MAX_MERGED_SOURCES).
 */
export function mergeRetrievals(
  outputs: RetrievalOutput[],
  limit: number,
): RetrievalOutput {
  const [original, ...parts] = outputs;
  if (!original) return { chunks: [], retrievalMs: 0, maxDenseScore: 0 };
  const partDegraded = outputs
    .map((o) => o.partDegraded ?? o.degraded)
    .find(Boolean);
  if (parts.length === 0) {
    return partDegraded ? { ...original, partDegraded } : original;
  }
  const cap = Math.max(
    limit,
    Math.min(limit + parts.length, MAX_MERGED_SOURCES),
  );
  const seen = new Set<string>();
  const chunks: VectorSearchResult[] = [];
  const add = (chunk: VectorSearchResult | undefined) => {
    if (!chunk || seen.has(chunk.chunkId) || chunks.length >= cap) return;
    seen.add(chunk.chunkId);
    chunks.push(chunk);
  };
  for (const chunk of original.chunks.slice(0, limit)) add(chunk);
  const depth = Math.max(0, ...parts.map((o) => o.chunks.length));
  for (let rank = 0; rank < depth && chunks.length < cap; rank += 1) {
    for (const out of parts) add(out.chunks[rank]);
  }
  return {
    chunks,
    // The original search alone says whether to try embeddings again this
    // turn; any search without them marks the reply (#982).
    ...(original.degraded ? { degraded: original.degraded } : {}),
    ...(partDegraded ? { partDegraded } : {}),
    retrievalMs: Math.max(0, ...outputs.map((o) => o.retrievalMs)),
    maxDenseScore: Math.max(0, ...outputs.map((o) => o.maxDenseScore)),
    // Searches run in parallel: the slowest rerank, every embedding (#617).
    rerankMs: Math.max(0, ...outputs.map((o) => o.rerankMs ?? 0)),
    embeddingTokens: outputs.reduce((n, o) => n + (o.embeddingTokens ?? 0), 0),
    embeddingCostUsd: outputs.reduce(
      (n, o) => n + (o.embeddingCostUsd ?? 0),
      0,
    ),
  };
}

/** Deadline for an optional rewritten-part search (#617). */
export const RETRIEVAL_PART_TIMEOUT_MS = 1500;

/**
 * Retrieves for every query in parallel and merges the results. Only the
 * original query (the first) must succeed: a rewritten part's search that
 * fails or outlasts `partTimeoutMs` is dropped and counted in the logs
 * (never its text).
 */
export async function retrieveForQueries(
  queries: string[],
  retrieve: (query: string) => Promise<RetrievalOutput>,
  limit: number,
  options: { partTimeoutMs?: number } = {},
): Promise<RetrievalOutput> {
  const started = Date.now();
  const partTimeoutMs = options.partTimeoutMs ?? RETRIEVAL_PART_TIMEOUT_MS;
  const [original, ...partQueries] = queries.map((q) => retrieve(q));
  // A part is dropped only when it outlasts both its own deadline and the
  // original search: waiting for the original costs a part nothing.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Error("part search timed out");
  const deadline = new Promise<never>((_, reject) => {
    const expire = () => reject(timedOut);
    const startTimer = () => {
      timer = setTimeout(
        expire,
        Math.max(0, started + partTimeoutMs - Date.now()),
      );
    };
    original?.then(startTimer, expire).catch(() => undefined);
  });
  deadline.catch(() => undefined);
  const settled = await Promise.allSettled(
    original
      ? [original, ...partQueries.map((p) => Promise.race([p, deadline]))]
      : [],
  );
  clearTimeout(timer);
  const [first] = settled;
  if (first?.status === "rejected") throw first.reason;
  const outputs = settled.flatMap((r) =>
    r.status === "fulfilled" ? [r.value] : [],
  );
  const failedParts = settled.length - outputs.length;
  if (failedParts > 0) {
    logger.warn({ failedParts }, "Rewritten-query retrieval failed");
  }
  const merged = mergeRetrievals(outputs, limit);
  // The turn may have missed what the dropped part would have found (#982).
  if (
    !merged.partDegraded &&
    settled.some((r) => r.status === "rejected" && r.reason === timedOut)
  ) {
    merged.partDegraded = "timeout";
  }
  return queries.length > 1
    ? { ...merged, retrievalMs: Date.now() - started }
    : merged;
}

/** English words that point back at an earlier turn ("it", "that one"). */
const FOLLOW_UP_WORDS_EN = new Set([
  "it",
  "its",
  "it's",
  "that",
  "this",
  "these",
  "those",
  "they",
  "them",
  "their",
  "theirs",
  "there",
  "he",
  "she",
  "him",
  "her",
  "his",
  "hers",
  "one",
  "ones",
  "same",
  "also",
  "too",
  "else",
  "other",
  "another",
  "more",
  "then",
  "again",
  "instead",
  "both",
  "either",
  "neither",
  "former",
  "latter",
  "above",
  "mentioned",
  "previous",
  "earlier",
  "here",
  "first",
  "second",
  "third",
  "last",
  "next",
  "option",
  "options",
  "choice",
]);
/** "the <noun>" that names something from the conversation, not a topic. */
const FOLLOW_UP_GENERIC_NOUNS_EN = new Set([
  "procedure",
  "treatment",
  "appointment",
  "service",
  "price",
  "cost",
  "product",
  "item",
  "order",
  "offer",
  "package",
  "plan",
  "doctor",
  "session",
  "booking",
  "slot",
  "time",
  "date",
  "branch",
  "one",
]);
/** English openers of an elliptical follow-up ("and on Friday?"). */
const FOLLOW_UP_OPENERS_EN = new Set(["and", "or", "but", "so", "also"]);
/** Arabic demonstratives, pronouns and "also"/"same" words. */
const FOLLOW_UP_WORDS_AR = new Set([
  "هذا",
  "هذه",
  "هذي",
  "هاذا",
  "هاذي",
  "هاد",
  "هادا",
  "هادي",
  "ذا",
  "ذي",
  "ذاك",
  "ذيك",
  "ذلك",
  "تلك",
  "هذول",
  "هذولا",
  "هاذول",
  "هؤلاء",
  "اولئك",
  "أولئك",
  "هو",
  "هي",
  "هم",
  "هن",
  "هما",
  "كمان",
  "برضو",
  "برضه",
  "بعد",
  "ايضا",
  "أيضا",
  "أيضاً",
  "ايضاً",
  "نفس",
  "نفسه",
  "نفسها",
  "الثاني",
  "الثانية",
  "التاني",
  "التانية",
  "غيره",
  "غيرها",
  "السابق",
  "المذكور",
  "الأول",
  "الاول",
  "الأولى",
  "الاولى",
  "الأخير",
  "الاخير",
  "الأخيرة",
  "الاخيرة",
  "الثالث",
  "الثالثة",
  "هنا",
  "هناك",
  "الخيار",
  "الإجراء",
  "الاجراء",
  "العلاج",
  "الموعد",
  "الخدمة",
  "السعر",
  "المنتج",
  "الطلب",
  "العرض",
  "الباقة",
  "الدكتور",
  "الجلسة",
  "الفرع",
]);
/** An Arabic word with an attached pronoun ("سعره", "مواعيدها", "عندهم"). */
const ARABIC_ATTACHED_PRONOUN = /^[؀-ۿ]{2,}(?:ه|ها|هم|هن|هما)$/;
/** Fewer words than this always go to the rewrite. */
const MIN_STANDALONE_WORDS = 4;
/** Topic words a follow-up must name itself to skip the rewrite. */
const MIN_TOPIC_WORDS = 2;
/**
 * Function words and topic-free words ("explain", "long", "take", "price"):
 * they do not say what a follow-up is about, so they never count as its
 * topic. "How long does recovery take?" names one topic word: rewritten.
 */
export const NON_TOPIC_WORDS = new Set([
  // English function words.
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "am",
  "do",
  "does",
  "did",
  "can",
  "could",
  "would",
  "should",
  "will",
  "shall",
  "may",
  "might",
  "must",
  "have",
  "has",
  "had",
  "i",
  "you",
  "we",
  "me",
  "my",
  "your",
  "our",
  "us",
  "to",
  "of",
  "in",
  "on",
  "at",
  "for",
  "with",
  "by",
  "from",
  "about",
  "as",
  "into",
  "if",
  "not",
  "no",
  "yes",
  "please",
  "thanks",
  "thank",
  "hi",
  "hello",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "how",
  "much",
  "many",
  "any",
  "some",
  "all",
  "very",
  "just",
  "really",
  "get",
  "got",
  // English topic-free words.
  "explain",
  "detail",
  "details",
  "detailed",
  "tell",
  "know",
  "info",
  "information",
  "long",
  "take",
  "takes",
  "time",
  "cost",
  "costs",
  "price",
  "prices",
  "need",
  "want",
  "like",
  "offer",
  "offers",
  "provide",
  "make",
  "book",
  "go",
  "come",
  "work",
  "works",
  "help",
  "say",
  "mean",
  "means",
  "happen",
  "happens",
  "start",
  "end",
  "open",
  "available",
  "possible",
  "good",
  "best",
  "better",
  "okay",
  "ok",
  "sure",
  "thing",
  "things",
  "way",
  "today",
  "tomorrow",
  "now",
  "later",
  "soon",
  "usually",
  "normally",
  "exactly",
  "example",
  "difference",
  "different",
  "kind",
  "type",
  "types",
  // Arabic function words.
  "هل",
  "كم",
  "ما",
  "ماذا",
  "متى",
  "اين",
  "أين",
  "وين",
  "كيف",
  "ليش",
  "لماذا",
  "في",
  "من",
  "الى",
  "إلى",
  "على",
  "عن",
  "مع",
  "او",
  "أو",
  "ثم",
  "لو",
  "اذا",
  "إذا",
  "انا",
  "أنا",
  "انت",
  "أنت",
  "انتم",
  "أنتم",
  "نحن",
  "عندكم",
  "عندك",
  "عندي",
  "لكم",
  "لك",
  "لي",
  "فيه",
  "فيها",
  "يا",
  "لا",
  "نعم",
  "ايوه",
  "ممكن",
  "لو سمحت",
  "سمحت",
  "فضلك",
  "شكرا",
  "مرحبا",
  "ابي",
  "ابغى",
  "أبي",
  "أبغى",
  "اريد",
  "أريد",
  "ودي",
  "شو",
  "ايش",
  "وش",
  "اي",
  "أي",
  "كل",
  "بعض",
  "جدا",
  "كثير",
  "شي",
  "شيء",
  // Arabic topic-free words.
  "اشرح",
  "شرح",
  "بالتفصيل",
  "تفاصيل",
  "التفاصيل",
  "معلومات",
  "تستغرق",
  "يستغرق",
  "ياخذ",
  "تاخذ",
  "مدة",
  "المدة",
  "فترة",
  "الفترة",
  "وقت",
  "الوقت",
  "سعر",
  "اسعار",
  "أسعار",
  "تكلفة",
  "التكلفة",
  "يكلف",
  "تكلف",
  "متوفر",
  "متاح",
  "احجز",
  "حجز",
  "اعرف",
  "أعرف",
  "قول",
  "قل",
  "يعني",
  "افضل",
  "أفضل",
  "الفرق",
  "نوع",
  "انواع",
  "أنواع",
  "اليوم",
  "بكرة",
  "غدا",
  "الحين",
  "الآن",
  "عادة",
  "اكثر",
  "أكثر",
  "زيادة",
  "تعطيني",
  "عطني",
  "اعطني",
  "أعطني",
  "قلي",
  "قولي",
  "خبرني",
]);

/**
 * Whether a follow-up can be searched as typed, so the multi-turn rewrite
 * (a model call on the critical path) is skipped (#617). Conservative: any
 * sign it leans on the conversation keeps the rewrite — a reference word or
 * attached pronoun, an elliptical opener, a short message, an answer to the
 * assistant's question, or anything the first-turn rewrite would restate
 * (Arabizi, dialect, several questions, typos).
 */
export function isSelfContainedFollowUp(
  latestQuery: string,
  history: ReadonlyArray<{ role: "user" | "assistant"; content: string }>,
): boolean {
  const text = latestQuery.trim();
  if (!text) return false;
  const lastAssistant = [...history]
    .reverse()
    .find((m) => m.role === "assistant");
  // Any question in the assistant's last turn: the visitor may be answering.
  if (lastAssistant && /[?؟]/.test(lastAssistant.content)) {
    return false;
  }
  if (detectRewriteReasons(text).length > 0) return false;
  const words = text
    .toLowerCase()
    .split(/\s+/)
    .map((w) =>
      w
        .replace(/[’‘`]/g, "'")
        .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}']+$/gu, "")
        // "that's", "they're", "it'll": the word before the contraction.
        .replace(/'(?:s|re|ll|d|ve|m)$/, ""),
    )
    .filter(Boolean);
  if (words.length < MIN_STANDALONE_WORDS) return false;
  const [first = "", second = ""] = words;
  if (FOLLOW_UP_OPENERS_EN.has(first)) return false;
  if (["what", "how"].includes(first) && second === "about") return false;
  // "و" (and) or "طيب"/"بس" (so/but) opening an Arabic follow-up.
  if (/^(?:و|ف)[؀-ۿ]/.test(first) || ["طيب", "بس", "اوك"].includes(first)) {
    return false;
  }
  const topicWords = words.filter(
    (w) => w.length >= 3 && !NON_TOPIC_WORDS.has(w) && !/^\d+$/.test(w),
  );
  if (topicWords.length < MIN_TOPIC_WORDS) return false;
  return !words.some(
    (w, i) =>
      FOLLOW_UP_WORDS_EN.has(w) ||
      FOLLOW_UP_WORDS_AR.has(w) ||
      ARABIC_ATTACHED_PRONOUN.test(w) ||
      (words[i - 1] === "the" && FOLLOW_UP_GENERIC_NOUNS_EN.has(w)),
  );
}

/** `promise`, or `onLate()` once `ms` pass without it settling. */
function withDeadline<T>(
  promise: Promise<T>,
  ms: number,
  onLate: () => Promise<T>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(onLate()), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * The `isGrounded` check of a first turn (#617): the original's search
 * clears the grounding bar on the sources the model will see (injected
 * text screened out). None for a multi-part message: the rewrite splits it
 * into questions, which one search of the whole message may not cover.
 * None for Arabizi either (#933): a grounded-looking search of the Latin
 * letters still misses the expected source, so the rewrite into Arabic
 * script always runs.
 */
export function groundedFirstTurnCheck(
  query: string,
  minDenseScore: number,
): ((retrieval: RetrievalOutput) => boolean) | undefined {
  const reasons = detectRewriteReasons(query);
  if (reasons.includes("multi_part") || reasons.includes("arabizi")) {
    return undefined;
  }
  return (retrieval) =>
    hasGroundedChunks(screenRetrievedChunks(retrieval.chunks), minDenseScore);
}

/**
 * Rewrite and retrieval overlapped (#617): the visitor's own words are
 * searched while the rewrite runs, so a rewrite costs the turn only its
 * own time. Every rewritten query that equals the original reuses that
 * search: the first-turn rewrite always keeps the original first, and an
 * unchanged, failed or timed-out follow-up rewrite returns it as is. The
 * search of a follow-up whose rewrite differs is discarded (its embedding
 * is still metered), so what the model sees is the same as before.
 *
 * With `isGrounded` (first turn only): when the original's search ends
 * first and already clears the grounding bar, the turn goes on with it and
 * the rewrite is aborted. Weak or empty searches still wait for the
 * rewrite (the Arabizi or dialect case it exists for).
 */
export async function retrieveWithRewrite(input: {
  query: string;
  rewrite: (signal: AbortSignal) => Promise<string[]>;
  retrieve: (query: string) => Promise<RetrievalOutput>;
  limit: number;
  isGrounded?: (retrieval: RetrievalOutput) => boolean;
  /**
   * Follow-up (#617): the rewrite's fallback query, also searched while it
   * runs, so a timed-out or failed rewrite waits for no further search.
   */
  fallbackQuery?: string;
}): Promise<{ queries: string[]; retrieval: RetrievalOutput }> {
  const original = input.retrieve(input.query);
  // Unused when the rewrite differs: its failure must not go unhandled.
  original.catch(() => undefined);
  const { fallbackQuery } = input;
  // A failed or stalled contextual search gives way to the visitor's own
  // words: the turn never fails on the fallback alone, and never waits for
  // it longer than for a reworded part (RETRIEVAL_PART_TIMEOUT_MS). So does
  // one that lost its embedding while the original's search kept its own
  // (#982); the turn is still marked.
  const originalMarked = async (
    partDegraded: NonNullable<RetrievalOutput["partDegraded"]>,
  ): Promise<RetrievalOutput> => ({ partDegraded, ...(await original) });
  const fallback =
    fallbackQuery !== undefined && fallbackQuery !== input.query
      ? withDeadline(
          input.retrieve(fallbackQuery).then(
            async (found) => {
              if (!found.degraded) return found;
              const own = await originalMarked(found.degraded).catch(
                () => found,
              );
              return own.degraded ? found : own;
            },
            () => original,
          ),
          RETRIEVAL_PART_TIMEOUT_MS,
          () => originalMarked("timeout"),
        )
      : undefined;
  fallback?.catch(() => undefined);
  const searched = (query: string) =>
    query === input.query
      ? original
      : fallback && query === fallbackQuery
        ? fallback
        : input.retrieve(query);
  const dropRewrite = new AbortController();
  const rewritten = input.rewrite(dropRewrite.signal);
  const { isGrounded } = input;
  if (isGrounded) {
    const groundedFirst = await Promise.race([
      original.then(isGrounded, () => false),
      rewritten.then(
        () => false,
        () => false,
      ),
    ]);
    if (groundedFirst) {
      dropRewrite.abort();
      const queries = [input.query];
      const retrieval = await retrieveForQueries(
        queries,
        () => original,
        input.limit,
      );
      return { queries, retrieval };
    }
  }
  const queries = await rewritten;
  const retrieval = await retrieveForQueries(queries, searched, input.limit);
  return { queries, retrieval };
}
