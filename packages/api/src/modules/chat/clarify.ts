/**
 * Clarifying questions (issue #622): when the customer's message is unclear,
 * or the knowledge base has only loosely related sources, the agent asks one
 * short question instead of guessing or refusing. Order per turn: query
 * rewrite first, clarify second, refuse last.
 *
 * The model ends such a reply with one machine-only line (see
 * `directives.ts`):
 *
 *   [[CLARIFY]]
 *
 * The server stores `metadata.clarify: true` on that reply. The next turn
 * reads it: after a clarifying question the agent answers, refuses or hands
 * off; it never asks a second one in a row.
 */
import {
  isBlankReply,
  parseDirectives,
  promisesBookedSlot,
} from "./directives";
import { isRefusalReply } from "./refusal-guard";

import type { ParsedDirectives } from "./directives";
import type { RefusalDecision } from "./refusal-guard";

/** Where a clarifying reply is marked on the agent message. */
export const CLARIFY_METADATA_KEY = "clarify";

/**
 * - `off`: the agent's setting is off.
 * - `allowed`: the model may ask one clarifying question this turn.
 * - `spent`: the previous reply was one; answer, refuse or hand off.
 */
export type ClarifyMode = "off" | "allowed" | "spent";

export function clarifyModeFor(input: {
  enabled: boolean;
  previousReplyClarified: boolean;
}): ClarifyMode {
  if (!input.enabled) return "off";
  return input.previousReplyClarified ? "spent" : "allowed";
}

/**
 * A turn the grounding bar would refuse, but whose retrieval found sources
 * that are only loosely related (they passed the store's lower, keyword-
 * backed floor), or whose message is underspecified (`isUnderspecifiedMessage`,
 * issue #926: "how much?" embeds too vaguely to find anything): the model
 * may ask what the customer means. A clear message with no related source
 * is out of scope: refuse.
 */
export function isWeakClarifyTurn(input: {
  mode: ClarifyMode;
  refusalReason: RefusalDecision["reason"];
  chunkCount: number;
  /** The first visitor message names no business, service or product. */
  underspecified?: boolean;
}): boolean {
  return (
    input.mode === "allowed" &&
    input.refusalReason === "no_grounded_chunks" &&
    (input.chunkCount > 0 || input.underspecified === true)
  );
}

/**
 * Whether a finished reply is stored as a clarifying question: the model
 * flagged it, the setting is on, and the visitor sees the model's own
 * question (not the refusal phrase, a handoff, an appointment
 * acknowledgement or time correction that replaces it, or nothing). Marked
 * even when it was not allowed (a second question the model asked anyway),
 * so the next turn still may not ask: never two in a row is kept in code.
 */
export function isClarifyReply(input: {
  mode: ClarifyMode;
  parsed: ParsedDirectives;
  isRefusal: boolean;
  visibleText: string;
}): boolean {
  return (
    input.mode !== "off" &&
    input.parsed.clarify === true &&
    !input.parsed.escalate &&
    !input.parsed.appointment &&
    !input.isRefusal &&
    !isBlankReply(input.visibleText) &&
    !promisesBookedSlot(input.visibleText)
  );
}

/**
 * A weak turn (`isWeakClarifyTurn`) that nothing else let through may only
 * ask or refuse: sources below the grounding bar never back an answer. The
 * refusal replaces any other reply; null keeps the model's question (or its
 * own refusal). A handoff still commits (its directive is applied from the
 * raw text), so it gets `handoffReply` instead: the visitor is told a
 * teammate takes over, and the model's prose never shows.
 */
export function weakTurnOverride(input: {
  rawModelText: string;
  refusalPhrase: string;
  handoffReply: string;
}): string | null {
  const parsed = parseDirectives(input.rawModelText, { timeZone: "UTC" });
  if (parsed.escalate) return input.handoffReply;
  const visible = parsed.visible.trim();
  if (isRefusalReply(visible, input.refusalPhrase)) return null;
  return isClarifyReply({
    mode: "allowed",
    parsed,
    isRefusal: false,
    visibleText: visible,
  })
    ? null
    : input.refusalPhrase;
}

/**
 * A `spent` turn (the previous reply was a clarifying question) may answer,
 * refuse or hand off, never ask again: a second question becomes the
 * refusal. Null keeps the model's reply.
 */
export function spentTurnOverride(input: {
  rawModelText: string;
  refusalPhrase: string;
}): string | null {
  const parsed = parseDirectives(input.rawModelText, { timeZone: "UTC" });
  const visible = parsed.visible.trim();
  if (visible === input.refusalPhrase.trim()) return null;
  return isClarifyReply({
    mode: "spent",
    parsed,
    isRefusal: false,
    visibleText: visible,
  })
    ? input.refusalPhrase
    : null;
}

/** Longest message (in words) that can be underspecified. */
const MAX_UNDERSPECIFIED_WORDS = 6;

/**
 * Question words and fillers (MSA, Saudi dialect, Arabizi, English, after
 * `normalizeForClarify`): allowed, but never enough on their own.
 */
const FILLER_WORDS = new Set(
  [
    "كم بكم شكثر كثر ما ماذا هي وش ايش شو متي اين وين فين كيف شلون هل في فيه",
    "يوجد عندكم لديكم لكم عندك ممكن اريد ابغي ابي ان لو سمحت من فضلك",
    "kam bkam el al wsh wesh esh fi fih abi abgha wain wen feen mta meta",
    "how much what is are the your you do have when where i want to a an",
    "there any please can of",
  ]
    .join(" ")
    .split(" "),
);

/** Generic topics (price, hours, booking, delivery, location, parking). */
const TOPIC_WORDS = new Set(
  [
    "سعر السعر الاسعار اسعار تكلفه التكلفه رسوم الرسوم اوقات وقت العمل",
    "الدوام دوام تفتحون تسكرون مواعيد المواعيد احجز حجز الحجز موعد التوصيل",
    "توصيل توصلون الشحن شحن موقعكم مكانكم الموقع العنوان عنوانكم موقف مواقف",
    "سيارات للسيارات",
    "si3r s3r as3ar dawam el-dawam a7jz ahjz 7jz maw3d tawseel tawsil shahn",
    "mawgif mawqif sayarat makan makankom",
    "price prices cost fee fees hours opening open book booking appointment",
    "reservation delivery shipping location address parking",
  ]
    .join(" ")
    .split(" "),
);

/** The word, or it without a leading "و" (and) or the article. */
function variantsOf(word: string): string[] {
  return [word, word.replace(/^و/, ""), word.replace(/^(?:و?ال|لل|بال)/, "")];
}

/** Spelling variants folded, so dialect and MSA spellings match. */
function normalizeForClarify(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .toLowerCase();
}

/**
 * A short message made only of question words and a generic topic, naming
 * no business, branch, service or product ("كم السعر؟", "wsh el dawam?",
 * "I want to book"): if <context> has different answers for several, the
 * model must ask which one is meant instead of guessing or listing all.
 */
export function isUnderspecifiedMessage(text: string): boolean {
  const words = normalizeForClarify(text)
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 0);
  if (words.length === 0 || words.length > MAX_UNDERSPECIFIED_WORDS) {
    return false;
  }
  const isTopic = (word: string) =>
    variantsOf(word).some((v) => TOPIC_WORDS.has(v));
  const isFiller = (word: string) =>
    variantsOf(word).some((v) => FILLER_WORDS.has(v));
  // "بكم؟" alone is a price question with no object.
  if (words.length === 1 && words[0] === "بكم") return true;
  return (
    words.some(isTopic) &&
    words.every((word) => isTopic(word) || isFiller(word))
  );
}

/** A stored agent reply's metadata marks a clarifying question. */
export function wasClarifyReply(
  metadata: Record<string, unknown> | null | undefined,
): boolean {
  return metadata?.[CLARIFY_METADATA_KEY] === true;
}
