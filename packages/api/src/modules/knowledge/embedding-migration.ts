import { and, asc, eq, gt, inArray, notExists, sql } from "@workspace/db";
import {
  aiCostEvent,
  dataSource,
  documentChunk,
  embeddingMigrationStage,
  ingestionJob,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import {
  aiConfig,
  configuredEmbeddingOrigin,
  isEmbeddingLive,
  OFFLINE_EMBEDDING_MODEL,
  resolveSourceEmbeddingModel,
} from "../ai/provider";
import { recordAuditEvent } from "../audit/service";
import {
  calculateEmbeddingCostUsd,
  isMeteredEmbedding,
} from "../chat/model-gateway";
import { assertWorkspaceId } from "../core/contracts";
import { chunkEmbeddingText, hasChunkContextMark } from "./chunker";
import { createDefaultEmbeddingProvider } from "./embeddings";
import { DEFAULT_VECTOR_DIMENSIONS } from "./vector-store";

import type { IEmbeddingProvider } from "../core/contracts";

const EMBEDDING_BATCH_SIZE = 100;

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const SUPPORTED_EMBEDDING_MODELS = new Set([
  "text-embedding-3-small",
  "text-embedding-3-large",
  "text-embedding-ada-002",
  OFFLINE_EMBEDDING_MODEL,
]);

export interface EmbeddingMigrationOutcome {
  migratedSources: number;
  migratedChunks: number;
  targetModel: string;
  targetDimensions: number;
  durationMs: number;
}

export interface EmbeddingMigrationTarget {
  targetModel: string;
  targetDimensions: number;
}

/** How the worker fences a migration attempt (lease, spend cap). */
export interface EmbeddingMigrationAttempt {
  /** Runs before each billable batch; throws once the attempt must stop. */
  beforeBatch?: () => Promise<void>;
  /** Runs the final swap; throws (rolls back) if the attempt lost its job. */
  transaction?: <T>(writes: (tx: Transaction) => Promise<T>) => Promise<T>;
}

/**
 * Refuses a target retrieval could not query with. Checked by the request
 * before it queues the job, and again by the worker before it pays for any
 * embedding.
 */
export function assertEmbeddingMigrationTarget(
  input: EmbeddingMigrationTarget,
  embedder: IEmbeddingProvider = createDefaultEmbeddingProvider(),
): void {
  if (
    !SUPPORTED_EMBEDDING_MODELS.has(input.targetModel) &&
    input.targetModel !== aiConfig.embeddingModel
  ) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "knowledge.unsupported_embedding_model",
      message: `Unsupported embedding model "${input.targetModel}"`,
    });
  }

  // Retrieval queries with resolveSourceEmbeddingModel; a target it would
  // not honour (any OpenAI name on a compatible endpoint, for example) would
  // store vectors from one model and query them with another.
  if (
    isEmbeddingLive() &&
    resolveSourceEmbeddingModel(input.targetModel) !== input.targetModel
  ) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "knowledge.unsupported_embedding_model",
      message: `Embedding model "${input.targetModel}" is not served by the configured provider`,
    });
  }

  // Offline vectors are lexical: labelling them with a live model name
  // would make live retrieval query them with another embedding space.
  if (!isEmbeddingLive() && input.targetModel !== OFFLINE_EMBEDDING_MODEL) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "knowledge.unsupported_embedding_model",
      message: `Offline embeddings can only be stored as "${OFFLINE_EMBEDDING_MODEL}", not "${input.targetModel}"`,
    });
  }

  if (
    input.targetDimensions !== DEFAULT_VECTOR_DIMENSIONS ||
    embedder.getDimensions() !== input.targetDimensions
  ) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "knowledge.embedding_dimension_mismatch",
      message: `Embedding dimension mismatch: pgvector column expects ${DEFAULT_VECTOR_DIMENSIONS}, got target=${input.targetDimensions} / provider=${embedder.getDimensions()}`,
    });
  }
}

/**
 * Removes staged vectors whose migration ended (failed, timed out, or an
 * abandoned attempt that staged a batch after its job was released). The
 * worker's reaper runs it on every pass.
 */
export async function deleteFinishedMigrationStage(
  workspaceId?: string,
): Promise<number> {
  const removed = await db
    .delete(embeddingMigrationStage)
    .where(
      inArray(
        embeddingMigrationStage.jobId,
        db
          .select({ id: ingestionJob.id })
          .from(ingestionJob)
          .where(
            and(
              eq(ingestionJob.type, "migrate"),
              inArray(ingestionJob.status, ["completed", "failed"]),
              workspaceId
                ? eq(ingestionJob.workspaceId, workspaceId)
                : undefined,
            ),
          ),
      ),
    )
    .returning({ jobId: embeddingMigrationStage.jobId });
  return removed.length;
}

/**
 * Re-embeds every chunk of the agent's ready sources with the target model,
 * as the worker's migrate job. Chunks are read and embedded one batch at a
 * time and the new vectors are staged in embedding_migration_stage, so memory
 * stays flat however large the agent is. The swap happens in one transaction
 * at the end, so retrieval never sees two embedding spaces at once. A retried
 * attempt keeps the vectors staged before (no batch is paid for twice).
 */
export async function migrateAgentEmbeddings(
  input: EmbeddingMigrationTarget & {
    jobId: string;
    workspaceId: string;
    agentId: string;
    actorUserId?: string;
  },
  deps: { embedder?: IEmbeddingProvider } = {},
  attempt: EmbeddingMigrationAttempt = {},
): Promise<EmbeddingMigrationOutcome> {
  const start = Date.now();
  const workspaceId = assertWorkspaceId(input.workspaceId);
  const embedder = deps.embedder ?? createDefaultEmbeddingProvider();
  assertEmbeddingMigrationTarget(input, embedder);

  const readySources = await db
    .select({
      id: dataSource.id,
      updatedAt: dataSource.updatedAt,
      name: dataSource.name,
      metadata: dataSource.metadata,
    })
    .from(dataSource)
    .where(
      and(
        eq(dataSource.workspaceId, workspaceId),
        eq(dataSource.agentId, input.agentId),
        eq(dataSource.status, "ready"),
      ),
    );

  const sourceIds = readySources.map((s) => s.id);
  // #623: a source keeps the embedding mode it was indexed in (its mark).
  const sourceById = new Map(readySources.map((s) => [s.id, s]));
  const snapshotUpdatedAt = new Map(
    readySources.map((s) => [s.id, s.updatedAt.getTime()]),
  );

  const notStaged = notExists(
    db
      .select({ chunkId: embeddingMigrationStage.chunkId })
      .from(embeddingMigrationStage)
      .where(
        and(
          eq(embeddingMigrationStage.jobId, input.jobId),
          eq(embeddingMigrationStage.chunkId, documentChunk.id),
        ),
      ),
  );
  const agentChunks = and(
    eq(documentChunk.workspaceId, workspaceId),
    eq(documentChunk.agentId, input.agentId),
    inArray(documentChunk.sourceId, sourceIds),
  );

  let costTokens = 0;
  let costUsd = 0;
  let lastChunkId = "";
  while (sourceIds.length > 0) {
    const batch = await db
      .select({
        id: documentChunk.id,
        content: documentChunk.content,
        heading: documentChunk.heading,
        sourceId: documentChunk.sourceId,
      })
      .from(documentChunk)
      .where(and(agentChunks, gt(documentChunk.id, lastChunkId), notStaged))
      .orderBy(asc(documentChunk.id))
      .limit(EMBEDDING_BATCH_SIZE);
    const lastRow = batch.at(-1);
    if (!lastRow) break;
    lastChunkId = lastRow.id;

    await attempt.beforeBatch?.();
    const embedResult = await embedder.generateEmbeddings({
      workspaceId,
      texts: batch.map((c) => {
        const source = sourceById.get(c.sourceId);
        return chunkEmbeddingText(
          c.content,
          { title: source?.name, heading: c.heading },
          hasChunkContextMark(source?.metadata),
        );
      }),
      model: input.targetModel,
      dimensions: input.targetDimensions,
    });

    // The provider has charged for the batch whatever happens next, so its
    // spend is recorded now and the next spend-cap check sees it. Each batch
    // is charged the combined price so far minus what was recorded, so
    // per-batch rounding never understates spend.
    if (isMeteredEmbedding(embedResult.model, embedResult.totalTokens)) {
      costTokens += embedResult.totalTokens;
      const usd = calculateEmbeddingCostUsd(embedResult.model, costTokens);
      await db.insert(aiCostEvent).values({
        workspaceId,
        agentId: input.agentId,
        model: embedResult.model,
        promptTokens: embedResult.totalTokens,
        completionTokens: 0,
        estimatedCostUsd: Math.max(0, usd - costUsd).toFixed(6),
      });
      costUsd = usd;
    }

    if (embedResult.model !== input.targetModel) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "knowledge.embedding_model_mismatch",
        message: `Expected embeddings from "${input.targetModel}", got "${embedResult.model}"`,
      });
    }
    if (embedResult.embeddings.length !== batch.length) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "knowledge.embedding_dimension_mismatch",
        message: "Embedding count mismatch during migration",
      });
    }

    const staged = batch.map((chunkRow, i) => {
      const vec = embedResult.embeddings[i]?.embedding ?? [];
      if (vec.length !== input.targetDimensions) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "knowledge.embedding_dimension_mismatch",
          message: `Embedding dimension mismatch: expected ${input.targetDimensions}, got ${vec.length}`,
        });
      }
      return { jobId: input.jobId, chunkId: chunkRow.id, embedding: vec };
    });
    await db
      .insert(embeddingMigrationStage)
      .values(staged)
      .onConflictDoNothing();
  }

  const runFinal =
    attempt.transaction ??
    (<T>(writes: (tx: Transaction) => Promise<T>) => db.transaction(writes));

  const agentSourcesCond = and(
    eq(dataSource.workspaceId, workspaceId),
    eq(dataSource.agentId, input.agentId),
  );

  const migratedChunks = await runFinal(async (tx) => {
    // Requests adding a source hold this lock while they save it with the
    // agent's current model, so none is added mid-swap with the old one.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`knowledge-sources:${input.agentId}`}))`,
    );
    // Every source of the agent is locked, so none is saved mid-swap.
    const agentSources = await tx
      .select({
        id: dataSource.id,
        status: dataSource.status,
        updatedAt: dataSource.updatedAt,
      })
      .from(dataSource)
      .where(agentSourcesCond)
      .for("update");
    const current = new Map(agentSources.map((src) => [src.id, src]));

    const modifiedDuringStage = sourceIds.some((id) => {
      const src = current.get(id);
      return (
        !src ||
        src.status !== "ready" ||
        src.updatedAt.getTime() !== snapshotUpdatedAt.get(id)
      );
    });

    // Any vector of the agent without a staged one (a source read since the
    // snapshot) would stay in the old embedding space after the swap.
    const [unstaged] = await tx
      .select({ id: documentChunk.id })
      .from(documentChunk)
      .where(
        and(
          eq(documentChunk.workspaceId, workspaceId),
          eq(documentChunk.agentId, input.agentId),
          notStaged,
        ),
      )
      .limit(1);

    // A source being read right now would save old-model vectors after it.
    const [reading] =
      agentSources.length > 0
        ? await tx
            .select({ id: ingestionJob.id })
            .from(ingestionJob)
            .where(
              and(
                eq(ingestionJob.status, "processing"),
                inArray(
                  ingestionJob.sourceId,
                  agentSources.map((src) => src.id),
                ),
              ),
            )
            .limit(1)
        : [];

    if (modifiedDuringStage || unstaged || reading) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "knowledge.concurrent_modification",
        message:
          "One or more sources were modified during embedding migration; retry when ingestion is idle",
      });
    }

    const rows = await tx.execute(sql`
      UPDATE document_chunk AS dc
      SET embedding = s.embedding
      FROM embedding_migration_stage AS s
      WHERE s.job_id = ${input.jobId}
        AND dc.id = s.chunk_id
        AND dc.workspace_id = ${workspaceId}
        AND dc.agent_id = ${input.agentId}
      RETURNING dc.id
    `);
    const swapped = rows.length;

    // Every source moves, so one still waiting to be read (pending, failed)
    // is read with the target model, not the one it was created with. The
    // vectors now come from the configured provider and endpoint.
    if (agentSources.length > 0) {
      await tx
        .update(dataSource)
        .set({
          embeddingModel: input.targetModel,
          embeddingDimensions: input.targetDimensions,
          ...configuredEmbeddingOrigin(),
        })
        .where(agentSourcesCond);
    }
    if (sourceIds.length > 0) {
      await tx
        .update(dataSource)
        .set({ lastSyncedAt: new Date() })
        .where(and(agentSourcesCond, inArray(dataSource.id, sourceIds)));
    }

    await tx
      .delete(embeddingMigrationStage)
      .where(eq(embeddingMigrationStage.jobId, input.jobId));
    await tx
      .update(ingestionJob)
      .set({ status: "completed", completedAt: new Date(), heartbeatAt: null })
      .where(eq(ingestionJob.id, input.jobId));

    await recordAuditEvent(
      {
        workspaceId,
        actorType: input.actorUserId ? "user" : "system",
        actorId: input.actorUserId ?? null,
        action: "knowledge.embeddings_migrated",
        resourceType: "agent",
        resourceId: input.agentId,
        diff: {
          targetModel: input.targetModel,
          targetDimensions: input.targetDimensions,
          migratedSources: sourceIds.length,
          migratedChunks: swapped,
        },
      },
      tx,
    );
    return swapped;
  });

  return {
    migratedSources: sourceIds.length,
    migratedChunks,
    targetModel: input.targetModel,
    targetDimensions: input.targetDimensions,
    durationMs: Date.now() - start,
  };
}
