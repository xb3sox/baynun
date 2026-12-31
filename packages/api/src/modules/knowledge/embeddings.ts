import { APICallError, embedMany, RetryError } from "ai";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { reportModelFailure } from "../ai/outage";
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
/** Wait before the one retry of a call with a deadline (#982). */
const DEADLINE_RETRY_DELAY_MS = 150;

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

/** The SDK's last failure behind `error`. */
function rootCause(error: unknown): unknown {
  return RetryError.isInstance(error) ? error.lastError : error;
}

/** The wait the provider asked for, in ms; undefined when it named none. */
function retryAfterMs(error: unknown): number | undefined {
  const cause = rootCause(error);
  if (!APICallError.isInstance(cause)) return undefined;
  const ms = Number.parseFloat(cause.responseHeaders?.["retry-after-ms"] ?? "");
  if (!Number.isNaN(ms)) return ms;
  const value = cause.responseHeaders?.["retry-after"];
  if (!value) return undefined;
  const seconds = Number(value);
  const wait = Number.isNaN(seconds)
    ? Date.parse(value) - Date.now()
    : seconds * 1000;
  return Number.isNaN(wait) ? undefined : wait;
}

/**
 * One call with a deadline (#982), retried once when it failed fast: a brief
 * 503 or 429 costs a moment, not the answer. The wait and the failure must
 * leave half the deadline for the retry; a longer Retry-After, or a slow
 * failure, is final. Both attempts share `deadlineMs`.
 */
async function withOneFastRetry<T>(
  attempt: () => Promise<T>,
  deadlineMs: number,
): Promise<T> {
  const started = Date.now();
  try {
    return await attempt();
  } catch (error) {
    if (!embeddingOutage(error)) throw error;
    const wait = Math.max(DEADLINE_RETRY_DELAY_MS, retryAfterMs(error) ?? 0);
    if (Date.now() - started + wait > deadlineMs / 2) throw error;
    await sleep(wait);
    return attempt();
  }
}

/**
 * The outage behind a failed embedding call (#982), or undefined for one a
 * fallback must not hide: rejected credentials, a bad request or model, a
 * wrong vector size, an abort by the caller or our own bug.
 */
function embeddingOutage(error: unknown): EmbeddingOutage | undefined {
  const cause = rootCause(error);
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
  // A success whose body was cut off, empty or not JSON is an outage too.
  const isBrokenSuccess = statusCode >= 200 && statusCode < 300;
  return statusCode >= 500 || isBrokenSuccess
    ? { reason: "unavailable", statusCode }
    : undefined;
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
        const { timeoutMs } = parsed;
        const abortSignal = AbortSignal.timeout(timeoutMs ?? EMBED_TIMEOUT_MS);
        const embed = () =>
          embedManyImpl({
            model: resolveEmbeddingModel(model),
            values: parsed.texts,
            ...(includeDimensionsOption
              ? {
                  providerOptions: { openai: { dimensions: targetDimensions } },
                }
              : {}),
            abortSignal,
            // The SDK waits 2 s before its first retry: past such a deadline.
            ...(timeoutMs === undefined ? {} : { maxRetries: 0 }),
          });
        const result = await (timeoutMs === undefined
          ? embed()
          : withOneFastRetry(embed, timeoutMs));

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
        const failure = new EmbeddingProviderError(
          error instanceof Error ? error.message : "Embedding request failed",
          embeddingOutage(error),
        );
        const report = reportModelFailure(error, {
          model,
          rethrownAs: failure,
        });
        // A call with a deadline is part of a chat turn, which goes on.
        if (parsed.timeoutMs === undefined) await report;
        throw failure;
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
