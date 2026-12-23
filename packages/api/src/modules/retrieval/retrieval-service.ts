import { and, desc, eq } from "@workspace/db";
import { aiCostEvent, dataSource } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import {
  aiConfig,
  configuredEmbeddingOrigin,
  expectedSourceEmbeddingModel,
  isEmbeddingLive,
  resolveSourceEmbeddingModel,
} from "../ai/provider";
import {
  calculateEmbeddingCostUsd,
  isMeteredEmbedding,
} from "../chat/model-gateway";
import { assertWorkspaceId, EmbeddingProviderError } from "../core/contracts";
import { createDefaultEmbeddingProvider } from "../knowledge/embeddings";
import { createPgVectorStore } from "../knowledge/vector-store";
import { createDefaultReranker, liveRerankerMode } from "./default-reranker";
import { demoteOutdatedChunks } from "./recency";
import { rerankWithFallback } from "./rerank";
import { rerankCandidateCount, resolveRerankerMode } from "./rerankers";

import type { AiConfig, EmbeddingOrigin } from "../ai/provider";
import type {
  EmbeddingOutage,
  GenerateEmbeddingOutput,
  IEmbeddingProvider,
  IReranker,
  IVectorStore,
  VectorSearchResult,
} from "../core/contracts";

export const DEFAULT_RETRIEVAL_LIMIT = 5;
export const DEFAULT_CALIBRATED_THRESHOLD = 0.25;
/**
 * How long a question's embedding may take, retry included, before the search
 * goes on without it (#982). Text-only search refuses most questions, so a
 * slow embedding is worth waiting for, even past the 1.5 s first-token
 * target: this is for a provider that is down, not one that is slow.
 */
export const QUERY_EMBEDDING_TIMEOUT_MS = 3000;

/**
 * The model the query is embedded with: the offline model offline, else the
 * model ingestion would index the agent's latest source with.
 */
export function resolveQueryEmbeddingModel(
  latestSourceModel: string | null | undefined,
  config: AiConfig = aiConfig,
): string {
  return expectedSourceEmbeddingModel(latestSourceModel, config);
}

/** The embedding space of stored or query vectors: model and origin. */
export interface EmbeddingProvenance extends EmbeddingOrigin {
  embeddingModel: string | null;
}

/** "model via provider at host": server logs only, it names the endpoint. */
function describeProvenance(provenance: EmbeddingProvenance): string {
  const model = provenance.embeddingModel ?? "an unknown model";
  if (!provenance.embeddingProvider) return `${model} (unknown endpoint)`;
  return provenance.embeddingEndpoint
    ? `${model} via ${provenance.embeddingProvider} at ${provenance.embeddingEndpoint}`
    : `${model} via ${provenance.embeddingProvider}`;
}

function isSameOrigin(a: EmbeddingOrigin, b: EmbeddingOrigin): boolean {
  return (
    a.embeddingProvider === b.embeddingProvider &&
    a.embeddingEndpoint === b.embeddingEndpoint
  );
}

/**
 * The model, and whether its origin differs, for the refusal message. Never
 * the provider or host: the message reaches widget visitors (onError).
 */
function describeForCaller(
  source: EmbeddingProvenance,
  query: EmbeddingProvenance,
): string {
  const model = source.embeddingModel ?? "an unknown model";
  if (!source.embeddingProvider) return `${model} (unknown origin)`;
  return isSameOrigin(source, query) ? model : `${model} (another origin)`;
}

/**
 * Refuses a query unless every ready source holds vectors from the query's
 * embedding space: vectors from another space (offline vs live, another
 * model, or the same model name from another endpoint) would be compared
 * with the query vector and rank wrong. Each source matching the provider
 * on its own is not enough; they must all match the one model and origin
 * the query is embedded with. An unknown origin never matches. The
 * endpoints are logged, not returned.
 */
export function assertSourcesQueryable(
  sources: ReadonlyArray<EmbeddingProvenance>,
  query: EmbeddingProvenance,
  logContext: { workspaceId?: string; agentId?: string } = {},
): void {
  const foreign = sources.filter(
    (src) =>
      !src.embeddingProvider ||
      src.embeddingModel !== query.embeddingModel ||
      !isSameOrigin(src, query),
  );
  if (foreign.length === 0) return;
  logger.warn(
    {
      ...logContext,
      sources: [...new Set(foreign.map(describeProvenance))],
      query: describeProvenance(query),
    },
    "Refused retrieval: knowledge is from another embedding space",
  );
  const stored = [
    ...new Set(foreign.map((src) => describeForCaller(src, query))),
  ];
  throw new HttpException(HttpStatusCode.CONFLICT, {
    code: "knowledge.embedding_provenance_mismatch",
    message: `Knowledge was embedded with ${stored.join(", ")}, but queries are embedded with ${query.embeddingModel ?? "an unknown model"}; re-index or migrate the agent's sources`,
  });
}

export { createPassThroughReranker } from "./rerank";

export interface RetrievalOutput {
  chunks: VectorSearchResult[];
  /** The whole search: embedding, vector search and rerank. */
  retrievalMs: number;
  maxDenseScore: number;
  /** Of `retrievalMs`, the rerank's share (#617). */
  rerankMs?: number;
  /** The query embedding's tokens and cost (#617). */
  embeddingTokens?: number;
  embeddingCostUsd?: number;
  /**
   * Set when the question could not be embedded and full-text search alone
   * found `chunks` (#982): a passage of each holds the question's every word.
   */
  degraded?: EmbeddingOutage["reason"];
  /**
   * Set by mergeRetrievals when any of a turn's searches was `degraded`, the
   * original or a reworded part: `chunks` may lack a source, or hold one
   * found by text alone (#982).
   */
  partDegraded?: EmbeddingOutage["reason"];
}

export async function retrieveWorkspaceChunks(
  input: {
    workspaceId: string;
    agentId: string;
    query: string;
    model?: string;
    dimensions?: number;
    limit?: number;
    scoreThreshold?: number;
    /**
     * The query embedding's usage, reported as soon as it is paid for: a
     * search that fails or is dropped later still cost it (#617).
     */
    onEmbeddingUsage?: (usage: { tokens: number; costUsd: number }) => void;
    /**
     * Search by full text alone when the embedding provider is down or slow
     * (#982). Only for live replies: without it the search fails, so an
     * evaluation or release gate never scores a degraded search as normal.
     */
    fallbackToText?: boolean;
  },
  deps: {
    embedder?: IEmbeddingProvider;
    vectorStore?: IVectorStore;
    reranker?: IReranker;
    /** Vector candidates for the reranker (#605); default: the flag's pool. */
    rerankCandidates?: number;
  } = {},
): Promise<RetrievalOutput> {
  const start = Date.now();
  const workspaceId = assertWorkspaceId(input.workspaceId);
  const embedder = deps.embedder ?? createDefaultEmbeddingProvider();
  const vectorStore = deps.vectorStore ?? createPgVectorStore();
  const reranker =
    deps.reranker ??
    createDefaultReranker((cost) => {
      // Metered like the query embedding; a failed write never fails a search.
      void db
        .insert(aiCostEvent)
        .values({
          workspaceId,
          agentId: input.agentId,
          model: cost.model,
          promptTokens: cost.promptTokens,
          completionTokens: cost.completionTokens,
          estimatedCostUsd: cost.costUsd.toFixed(6),
        })
        .catch((error: unknown) => {
          logger.warn(
            {
              workspaceId,
              agentId: input.agentId,
              model: cost.model,
              error: error instanceof Error ? error.message : String(error),
            },
            "Failed to record rerank cost event",
          );
        });
    });

  const limit = input.limit ?? DEFAULT_RETRIEVAL_LIMIT;
  const candidateCount =
    deps.rerankCandidates ??
    (deps.reranker
      ? limit
      : rerankCandidateCount(liveRerankerMode(resolveRerankerMode()), limit));
  const scoreThreshold = input.scoreThreshold ?? DEFAULT_CALIBRATED_THRESHOLD;

  let resolvedModel = input.model;
  let resolvedDimensions = input.dimensions;
  if ((!resolvedModel || resolvedDimensions === undefined) && !deps.embedder) {
    const readySources = await db
      .select({
        embeddingModel: dataSource.embeddingModel,
        embeddingDimensions: dataSource.embeddingDimensions,
        embeddingProvider: dataSource.embeddingProvider,
        embeddingEndpoint: dataSource.embeddingEndpoint,
        totalChunks: dataSource.totalChunks,
      })
      .from(dataSource)
      .where(
        and(
          eq(dataSource.workspaceId, workspaceId),
          eq(dataSource.agentId, input.agentId),
          eq(dataSource.status, "ready"),
        ),
      )
      .orderBy(desc(dataSource.updatedAt));
    // A source without chunks holds no vectors to compare.
    const sourcesWithVectors = readySources.filter(
      (src) => src.totalChunks > 0,
    );
    const latestReadySource = sourcesWithVectors[0] ?? readySources[0];
    const candidate = latestReadySource?.embeddingModel ?? undefined;

    // Provenance: vectors from another embedding space (offline vs live,
    // another model, or another endpoint) would rank silently wrong against
    // this query's vector. Every source must match the model and origin the
    // query is embedded with; refuse until the others are re-indexed or
    // migrated.
    if (!resolvedModel) {
      assertSourcesQueryable(
        sourcesWithVectors,
        {
          embeddingModel: resolveQueryEmbeddingModel(candidate),
          ...configuredEmbeddingOrigin(),
        },
        { workspaceId, agentId: input.agentId },
      );
    }

    // Same rule as ingestion (resolveSourceEmbeddingModel). Offline, no
    // model is passed: the deterministic embedder must not echo (and meter)
    // a stored OpenAI name.
    if (!resolvedModel && candidate && isEmbeddingLive()) {
      resolvedModel = resolveSourceEmbeddingModel(candidate);
    }
    if (
      resolvedDimensions === undefined &&
      typeof latestReadySource?.embeddingDimensions === "number" &&
      latestReadySource.embeddingDimensions > 0
    ) {
      resolvedDimensions = latestReadySource.embeddingDimensions;
    }
  }

  const embeddingStarted = Date.now();
  let embedOutput: GenerateEmbeddingOutput;
  try {
    embedOutput = await embedder.generateEmbeddings({
      workspaceId,
      texts: [input.query],
      ...(resolvedModel ? { model: resolvedModel } : {}),
      dimensions: resolvedDimensions ?? embedder.getDimensions(),
      ...(input.fallbackToText
        ? { timeoutMs: QUERY_EMBEDDING_TIMEOUT_MS }
        : {}),
    });
  } catch (error) {
    const outage =
      error instanceof EmbeddingProviderError ? error.outage : undefined;
    if (!input.fallbackToText || !outage) throw error;
    const embeddingMs = Date.now() - embeddingStarted;
    // Not reranked: every chunk already holds the whole question, and the
    // reranker may be on the provider that just failed.
    const found = await vectorStore.searchText({
      workspaceId,
      agentId: input.agentId,
      queryText: input.query,
      limit: candidateCount,
      scoreThreshold,
    });
    // The provider's message may quote its input: only the status is logged.
    logger.warn(
      {
        workspaceId,
        agentId: input.agentId,
        ...outage,
        embeddingMs,
        matches: found.length,
      },
      "Query embedding failed: searched by full text only",
    );
    return {
      chunks: demoteOutdatedChunks(found, limit),
      retrievalMs: Date.now() - start,
      maxDenseScore: 0,
      degraded: outage.reason,
    };
  }

  const embeddingCostUsd = calculateEmbeddingCostUsd(
    embedOutput.model,
    embedOutput.totalTokens,
  );
  input.onEmbeddingUsage?.({
    tokens: embedOutput.totalTokens,
    costUsd: embeddingCostUsd,
  });
  if (isMeteredEmbedding(embedOutput.model, embedOutput.totalTokens)) {
    try {
      await db.insert(aiCostEvent).values({
        workspaceId,
        agentId: input.agentId,
        model: embedOutput.model,
        promptTokens: embedOutput.totalTokens,
        completionTokens: 0,
        estimatedCostUsd: embeddingCostUsd.toFixed(6),
      });
    } catch (error) {
      logger.warn(
        {
          workspaceId,
          agentId: input.agentId,
          model: embedOutput.model,
          error: error instanceof Error ? error.message : String(error),
        },
        "Failed to record query embedding cost event",
      );
    }
  }

  const denseVector = embedOutput.embeddings[0]?.embedding ?? [];
  const rawResults = await vectorStore.search({
    workspaceId,
    agentId: input.agentId,
    denseVector,
    queryText: input.query,
    // Defence in depth after the provenance check: the SQL only compares
    // chunks whose source was embedded with the query's model.
    embeddingModel: embedOutput.model,
    limit: candidateCount,
    scoreThreshold,
  });

  const embeddingUsage = {
    embeddingTokens: embedOutput.totalTokens,
    embeddingCostUsd,
  };
  if (rawResults.length === 0) {
    return {
      chunks: [],
      retrievalMs: Date.now() - start,
      maxDenseScore: 0,
      rerankMs: 0,
      ...embeddingUsage,
    };
  }

  // An optional step (#617): a slow or failing reranker keeps vector order.
  const rerankStarted = Date.now();
  const { results: reranked, status: rerankStatus } = await rerankWithFallback(
    reranker,
    {
      workspaceId,
      query: input.query,
      candidates: rawResults.map((r) => ({
        chunkId: r.chunkId,
        content: r.content,
        initialScore: r.score,
      })),
      // The whole pool: recency below may promote a chunk past `limit`.
      topN: rawResults.length,
      minScoreThreshold: 0,
    },
  );
  const rerankMs = Date.now() - rerankStarted;
  if (rerankStatus !== "reranked") {
    logger.warn(
      { workspaceId, agentId: input.agentId, rerankStatus, rerankMs },
      "Rerank fell back to vector order",
    );
  }

  const byId = new Map(rawResults.map((r) => [r.chunkId, r]));
  // An outdated chunk ranks below a newer one on the same topic (#939).
  const ordered = demoteOutdatedChunks(
    reranked
      .map((r) => byId.get(r.chunkId))
      .filter((r): r is VectorSearchResult => !!r),
    limit,
  );

  const maxDenseScore = ordered.reduce(
    (max, item) => Math.max(max, item.denseScore ?? item.score),
    0,
  );

  return {
    chunks: ordered,
    retrievalMs: Date.now() - start,
    maxDenseScore,
    rerankMs,
    ...embeddingUsage,
  };
}
