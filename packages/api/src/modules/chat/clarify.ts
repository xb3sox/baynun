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
 * backed floor): the model sees them and may ask what the customer means.
 * No related source at all means the message is out of scope: refuse.
 */
export function isWeakClarifyTurn(input: {
  mode: ClarifyMode;
  refusalReason: RefusalDecision["reason"];
  chunkCount: number;
}): boolean {
  return (
    input.mode === "allowed" &&
    input.refusalReason === "no_grounded_chunks" &&
    input.chunkCount > 0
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
  if (visible === input.refusalPhrase.trim()) return null;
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

/** A stored agent reply's metadata marks a clarifying question. */
export function wasClarifyReply(
  metadata: Record<string, unknown> | null | undefined,
): boolean {
  return metadata?.[CLARIFY_METADATA_KEY] === true;
}
