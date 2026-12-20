import { scanVisitorInjection } from "./injection-guard";

import type { VectorSearchResult } from "../core/contracts";

export const DEFAULT_REFUSAL_PHRASE =
  "I could not verify that from the available sources.";

export interface RefusalDecision {
  shouldRefuse: boolean;
  /** `input_too_long`: too long to read whole (issue #656), fails closed. */
  reason?:
    | "no_grounded_chunks"
    | "prompt_injection_detected"
    | "input_too_long";
  refusalText: string;
}

export interface RefusalEvaluateInput {
  query: string;
  chunks: VectorSearchResult[];
  refusalPhrase?: string;
  minDenseScore?: number;
}

/** At least one source scores at or above `minScore` (the grounding bar). */
export function hasGroundedChunks(
  chunks: VectorSearchResult[],
  minScore: number,
): boolean {
  return chunks.some((chunk) => (chunk.denseScore ?? chunk.score) >= minScore);
}

export interface IRefusalGuard {
  evaluate(input: RefusalEvaluateInput): RefusalDecision;
}

export function createGroundingRefusalGuard(): IRefusalGuard {
  return {
    evaluate(input: RefusalEvaluateInput): RefusalDecision {
      const refusalText = input.refusalPhrase?.trim() || DEFAULT_REFUSAL_PHRASE;
      const minScore = input.minDenseScore ?? 0.25;

      // Only the current message: earlier flagged turns are withheld from
      // the model instead, so one cannot lock the conversation (#606). Read
      // in bounded windows (issue #656); a text too long to read whole
      // fails closed.
      const { detected, truncated } = scanVisitorInjection(input.query);
      if (detected) {
        return {
          shouldRefuse: true,
          reason: "prompt_injection_detected",
          refusalText,
        };
      }
      if (truncated) {
        return { shouldRefuse: true, reason: "input_too_long", refusalText };
      }

      if (!hasGroundedChunks(input.chunks, minScore)) {
        return {
          shouldRefuse: true,
          reason: "no_grounded_chunks",
          refusalText,
        };
      }

      return {
        shouldRefuse: false,
        refusalText,
      };
    },
  };
}

/** Longest reply that can be a (translated) refusal: one or two sentences. */
const MAX_TRANSLATED_REFUSAL_CHARS = 240;

/**
 * The refusal phrase in the customer's language (issue #916): the model
 * translates it for a customer who writes in another language (at least
 * Arabic, its dialects and English).
 */
const TRANSLATED_REFUSAL_PATTERNS = [
  /\b(?:couldn't|could not|can't|cannot|am unable to|was unable to|unable to|wasn't able to|was not able to) (?:verify|confirm)\b/i,
  /\b(?:couldn't|could not|can't|cannot|unable to) find (?:that|this|an answer|the answer|any information|information|it)\b/i,
  /\b(?:don't|do not) have (?:that |this |any |enough )?information\b/i,
  /(?:لم|لا) (?:أتمكن|اتمكن|نتمكن|أستطع|استطع|نستطع|أستطيع|استطيع|نستطيع) من (?:التحقق|التأكد)/,
  /(?:لا|ليس) (?:تتوفر|يتوفر|توجد|يوجد|لدي|لدينا|عندي) (?:لدي |لدينا )?(?:أي )?معلوم/,
  /ما (?:قدرت|قدرنا|أقدر|اقدر|نقدر) (?:أتأكد|اتأكد|أتحقق|اتحقق|نتأكد|نتحقق)/,
  /ما (?:عندي|عندنا|لدي) معلوم/,
];

/**
 * Whether the model's visible reply is the refusal: the configured phrase
 * exactly, or a short translation of it. A reply with a citation, a link or
 * a number states something, so it is an answer even when it reads alike.
 */
export function isRefusalReply(text: string, refusalPhrase: string): boolean {
  const reply = text.trim();
  if (reply.length === 0) return false;
  if (reply === refusalPhrase.trim()) return true;
  if (reply.length > MAX_TRANSLATED_REFUSAL_CHARS) return false;
  if (/\[\d+\]|https?:\/\/|[\d٠-٩]/u.test(reply)) return false;
  return TRANSLATED_REFUSAL_PATTERNS.some((pattern) => pattern.test(reply));
}
