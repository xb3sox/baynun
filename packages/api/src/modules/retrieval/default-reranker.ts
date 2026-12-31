import { generateText } from "ai";

import { reportModelFailure } from "../ai/outage";
import {
  aiConfig,
  isChatLive,
  isEmbeddingLive,
  resolveLanguageModel,
} from "../ai/provider";
import {
  calculateEmbeddingCostUsd,
  calculateModelCostUsd,
  estimateTokens,
} from "../chat/model-gateway";
import { createDefaultEmbeddingProvider } from "../knowledge/embeddings";
import { createPassThroughReranker } from "./rerank";
import {
  EMBEDDING_RERANK_MODEL,
  createEmbeddingReranker,
  createLlmReranker,
  resolveRerankerMode,
} from "./rerankers";

import type { IReranker } from "../core/contracts";
import type { LlmRerankGenerate, RerankerMode } from "./rerankers";

export interface RerankCost {
  model: string;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
}

/** The AI SDK call behind the LLM reranker; usage estimated when missing. */
export const generateRerankText: LlmRerankGenerate = async (request) => {
  const res = await generateText({
    model: resolveLanguageModel(request.model),
    system: request.system,
    prompt: request.prompt,
    maxOutputTokens: request.maxOutputTokens,
  }).catch((error: unknown) => {
    // Not waited for: the search goes on without the new order.
    void reportModelFailure(error, { model: request.model });
    throw error;
  });
  return {
    text: res.text,
    promptTokens:
      res.usage.inputTokens ??
      estimateTokens(`${request.system}\n${request.prompt}`),
    completionTokens: res.usage.outputTokens ?? estimateTokens(res.text),
  };
};

/**
 * The reranker for a mode (#605). Off, or a mode whose provider is not live
 * (CI, tests, offline): the pass-through, so no paid call is ever made there.
 */
export function createRerankerForMode(
  mode: RerankerMode,
  options: {
    model?: string;
    onCost?: (cost: RerankCost) => void;
    generate?: LlmRerankGenerate;
  } = {},
): IReranker {
  const live = liveRerankerMode(mode);
  if (live === "llm") {
    return createLlmReranker({
      model: options.model ?? aiConfig.utilityModel,
      generate: options.generate ?? generateRerankText,
      onUsage: (u) =>
        options.onCost?.({
          ...u,
          costUsd: calculateModelCostUsd(
            u.model,
            u.promptTokens,
            u.completionTokens,
          ),
        }),
    });
  }
  if (live === "embedding") {
    return createEmbeddingReranker({
      embedder: createDefaultEmbeddingProvider(),
      model: EMBEDDING_RERANK_MODEL,
      onUsage: (u) =>
        options.onCost?.({
          model: u.model,
          promptTokens: u.tokens,
          completionTokens: 0,
          costUsd: calculateEmbeddingCostUsd(u.model, u.tokens),
        }),
    });
  }
  return createPassThroughReranker();
}

/** The mode as it will run: off when its provider is not live. */
export function liveRerankerMode(mode: RerankerMode): RerankerMode {
  if (mode === "llm" && isChatLive()) return "llm";
  if (mode === "embedding" && isEmbeddingLive()) return "embedding";
  return "off";
}

/** The reranker the `RETRIEVAL_RERANKER` flag selects; off by default. */
export function createDefaultReranker(
  onCost?: (cost: RerankCost) => void,
): IReranker {
  return createRerankerForMode(resolveRerankerMode(), { onCost });
}
