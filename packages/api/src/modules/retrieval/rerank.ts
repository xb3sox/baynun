import { assertWorkspaceId, rerankInputSchema } from "../core/contracts";

import type { IReranker, RerankedResult, RerankInput } from "../core/contracts";

/** Orders candidates by their vector score: no model call. */
export function createPassThroughReranker(): IReranker {
  return {
    async rerank(input: RerankInput): Promise<RerankedResult[]> {
      const parsed = rerankInputSchema.parse(input);
      assertWorkspaceId(parsed.workspaceId);

      return parsed.candidates
        .filter((c) => c.initialScore >= 0)
        .sort((a, b) => b.initialScore - a.initialScore)
        .slice(0, parsed.topN)
        .map((c) => ({
          chunkId: c.chunkId,
          relevanceScore: c.initialScore,
          content: c.content,
        }));
    },
  };
}

/**
 * Deadline for the reranker, an optional step (#617): past it the reply
 * keeps the vector order rather than wait.
 */
export const RERANK_TIMEOUT_MS = 1500;

export interface RerankOutcome {
  results: RerankedResult[];
  status: "reranked" | "timed_out" | "errored";
}

/**
 * Reranks within `timeoutMs`. On a timeout or an error the candidates keep
 * their vector order, so a slow or failing reranker never fails a reply.
 */
export async function rerankWithFallback(
  reranker: IReranker,
  input: RerankInput,
  timeoutMs: number = RERANK_TIMEOUT_MS,
): Promise<RerankOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"timed_out">((resolve) => {
    timer = setTimeout(() => resolve("timed_out"), timeoutMs);
  });
  try {
    const outcome = await Promise.race([reranker.rerank(input), deadline]);
    if (outcome !== "timed_out")
      return { results: outcome, status: "reranked" };
    return {
      results: await createPassThroughReranker().rerank(input),
      status: "timed_out",
    };
  } catch {
    return {
      results: await createPassThroughReranker().rerank(input),
      status: "errored",
    };
  } finally {
    clearTimeout(timer);
  }
}
