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
