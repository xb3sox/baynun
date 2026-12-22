import { APICallError, embedMany, RetryError } from "ai";
import { createHash } from "node:crypto";

import {
  aiConfig,
  isEmbeddingLive,
  resolveEmbeddingModel,
  STORED_EMBEDDING_DIMENSIONS,
  supportsDimensionsOption,
} from "../ai/provider";
import {
  assertWorkspaceId,
  EmbeddingProviderError,
  generateEmbeddingInputSchema,
} from "../core/contracts";
import { estimateTokens } from "./chunker";

import type {
  EmbeddingOutage,
  GenerateEmbeddingInput,
  GenerateEmbeddingOutput,
  IEmbeddingProvider,
} from "../core/contracts";
import type { EmbeddingModel } from "ai";

const DEFAULT_DIMENSIONS = STORED_EMBEDDING_DIMENSIONS;
const EMBED_TIMEOUT_MS = 10_000;

export type OpenAIEmbedManyFn = (options: {
  model: EmbeddingModel;
  values: string[];
  providerOptions?: { openai: { dimensions: number } };
  abortSignal?: AbortSignal;
  maxRetries?: number;
}) => Promise<{
  embeddings: number[][];
  usage?: { tokens?: number };
}>;

/**
 * The outage behind a failed embedding call (#982), or undefined for one a
 * fallback must not hide: rejected credentials, a bad request or model, a
 * wrong vector size, an abort by the caller or our own bug.
 */
function embeddingOutage(error: unknown): EmbeddingOutage | undefined {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (cause instanceof Error && cause.name === "TimeoutError") {
    return { reason: "timeout" };
  }
  if (!APICallError.isInstance(cause)) return undefined;
  const { statusCode } = cause;
  // No response at all: the SDK marks a failed connection as retryable.
  if (statusCode === undefined) {
    return cause.isRetryable ? { reason: "unavailable" } : undefined;
  }
  if (statusCode === 408) return { reason: "timeout", statusCode };
  if (statusCode === 429) return { reason: "rate_limit", statusCode };
  return statusCode >= 500 ? { reason: "unavailable", statusCode } : undefined;
}

export function createOpenAIEmbeddingProvider(
  modelName = aiConfig.embeddingModel,
  dimensions = DEFAULT_DIMENSIONS,
  deps: { embedManyFn?: OpenAIEmbedManyFn } = {},
): IEmbeddingProvider {
  const embedManyImpl = deps.embedManyFn ?? embedMany;

  return {
    getDimensions: () => dimensions,
    async generateEmbeddings(
      input: GenerateEmbeddingInput,
    ): Promise<GenerateEmbeddingOutput> {
      const parsed = generateEmbeddingInputSchema.parse(input);
      assertWorkspaceId(parsed.workspaceId);

      if (parsed.dimensions !== undefined && parsed.dimensions !== dimensions) {
        throw new EmbeddingProviderError(
          `Embedding dimension mismatch: expected ${dimensions}, got ${parsed.dimensions}`,
        );
      }

      const model = parsed.model ?? modelName;
      const targetDimensions = parsed.dimensions ?? dimensions;
      // OpenAI-compatible servers reject or ignore `dimensions`; the vector
      // length check below is what guarantees the stored size.
      const includeDimensionsOption = supportsDimensionsOption(model);

      try {
        const result = await embedManyImpl({
          model: resolveEmbeddingModel(model),
          values: parsed.texts,
          ...(includeDimensionsOption
            ? { providerOptions: { openai: { dimensions: targetDimensions } } }
            : {}),
          abortSignal: AbortSignal.timeout(
            parsed.timeoutMs ?? EMBED_TIMEOUT_MS,
          ),
          // The SDK waits 2 s before its first retry: past such a deadline.
          ...(parsed.timeoutMs === undefined ? {} : { maxRetries: 0 }),
        });

        for (const vec of result.embeddings) {
          if (vec.length !== targetDimensions) {
            throw new EmbeddingProviderError(
              `Embedding dimension mismatch: expected ${targetDimensions}, got ${vec.length} from model ${model}`,
            );
          }
        }

        const totalTokens = result.usage?.tokens ?? 0;
        return {
          model,
          totalTokens,
          embeddings: result.embeddings.map((embedding, idx) => ({
            embedding,
            tokenCount: estimateTokens(parsed.texts[idx] ?? ""),
          })),
        };
      } catch (error) {
        throw new EmbeddingProviderError(
          error instanceof Error ? error.message : "Embedding request failed",
          embeddingOutage(error),
        );
      }
    },
  };
}

/**
 * Deterministic local embedding adapter for unit/integration tests without live OpenAI calls.
 * Produces normalized 1536-dim bag-of-trigrams vectors preserving lexical similarity.
 */
const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "do",
  "for",
  "from",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "with",
]);

export function createDeterministicEmbeddingProvider(
  dimensions = DEFAULT_DIMENSIONS,
): IEmbeddingProvider {
  return {
    getDimensions: () => dimensions,
    async generateEmbeddings(
      input: GenerateEmbeddingInput,
    ): Promise<GenerateEmbeddingOutput> {
      const parsed = generateEmbeddingInputSchema.parse(input);
      assertWorkspaceId(parsed.workspaceId);

      if (parsed.dimensions !== undefined && parsed.dimensions !== dimensions) {
        throw new EmbeddingProviderError(
          `Embedding dimension mismatch: expected ${dimensions}, got ${parsed.dimensions}`,
        );
      }

      let totalTokens = 0;
      const embeddings = parsed.texts.map((text) => {
        const vec = Array.from({ length: dimensions }, () => 0);
        const tokens = text
          .toLowerCase()
          // Unicode-aware so Arabic text gets a real (lexical) vector, not
          // an all-zero one whose cosine distance is NaN.
          .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
          .split(/\s+/)
          .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

        for (const token of tokens) {
          const hash = createHash("sha256").update(token).digest();
          const idx = hash.readUInt16BE(0) % dimensions;
          vec[idx] = (vec[idx] ?? 0) + 1;
        }

        const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0)) || 1;
        const normalized = vec.map((v) => v / norm);
        const tokenCount = estimateTokens(text);
        totalTokens += tokenCount;
        return { embedding: normalized, tokenCount };
      });

      return {
        model: parsed.model ?? "deterministic-test-1536",
        totalTokens,
        embeddings,
      };
    },
  };
}

/** Production without an embedding provider: fail loudly, never fake vectors. */
export function createUnconfiguredEmbeddingProvider(): IEmbeddingProvider {
  return {
    getDimensions: () => DEFAULT_DIMENSIONS,
    generateEmbeddings: () =>
      Promise.reject(
        new EmbeddingProviderError(
          "No embedding provider is configured: set OPENAI_API_KEY (and AI_EMBEDDING_MODEL), or AI_EMBEDDING_PROVIDER=offline for lexical embeddings.",
        ),
      ),
  };
}

export function createDefaultEmbeddingProvider(): IEmbeddingProvider {
  if (isEmbeddingLive()) {
    return createOpenAIEmbeddingProvider();
  }
  if (aiConfig.embeddingProvider === "unconfigured") {
    return createUnconfiguredEmbeddingProvider();
  }
  return createDeterministicEmbeddingProvider();
}
