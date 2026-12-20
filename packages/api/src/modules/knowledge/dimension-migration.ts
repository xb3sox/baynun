import * as z from "zod";

import { sql } from "@workspace/db";
import { aiCostEvent } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import {
  aiConfig,
  configuredEmbeddingOrigin,
  isEmbeddingLive,
  OFFLINE_EMBEDDING_MODEL,
} from "../ai/provider";
import {
  calculateEmbeddingCostUsd,
  isMeteredEmbedding,
} from "../chat/model-gateway";
import { chunkEmbeddingText, hasChunkContextMark } from "./chunker";
import {
  createDeterministicEmbeddingProvider,
  createOpenAIEmbeddingProvider,
} from "./embeddings";

import type { AiConfig } from "../ai/provider";
import type { IEmbeddingProvider } from "../core/contracts";

/**
 * Moving every stored vector to another embedding size (issue #199). The
 * operator runs it step by step (docs/runbooks/embedding-dimension-migration.md):
 *
 * 1. prepare: a nullable `embedding_next vector(N)` column, with the plan
 *    (model, size, provider, endpoint) recorded on it so every step agrees.
 * 2. backfill: re-embeds every chunk, agent by agent in batches, recording
 *    spend in ai_cost_event and checking the workspace spend cap before each
 *    billable batch. Resumable: only chunks without a new vector are read.
 * 3. index: builds the HNSW index on the new column CONCURRENTLY.
 * 4. swap: in one transaction, drops the old column (and its index), renames
 *    the new one and its index into place and relabels every source.
 *
 * Every step takes the database it runs on, so a test can run them on an
 * isolated copy of the tables.
 */

type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Executor = Database | Transaction;

/** pgvector indexes `vector` columns with HNSW up to 2,000 dimensions. */
export const MAX_INDEXED_DIMENSIONS = 2000;
const BATCH_SIZE = 100;
const NEXT_INDEX = "document_chunk_embedding_next_hnsw_idx";

export const dimensionMigrationPlanSchema = z.object({
  embeddingModel: z.string().regex(/^[\w.:/-]{1,200}$/),
  embeddingDimensions: z.number().int().min(1).max(MAX_INDEXED_DIMENSIONS),
  embeddingProvider: z.enum(["openai", "offline"]),
  embeddingEndpoint: z
    .string()
    .regex(/^[\w.:[\]-]{1,255}$/)
    .nullable(),
});

export type DimensionMigrationPlan = z.infer<
  typeof dimensionMigrationPlanSchema
>;

export interface DimensionMigrationStatus {
  /** Size of the live `document_chunk.embedding` column. */
  liveDimensions: number | null;
  plan: DimensionMigrationPlan | null;
  totalChunks: number;
  /** Chunks the backfill has not given a new vector yet; null: no plan. */
  remainingChunks: number | null;
  index: "missing" | "invalid" | "ready";
}

export interface DimensionBackfillOptions {
  executor?: Database;
  embedder?: IEmbeddingProvider;
  /**
   * Runs before each billable batch; throwing a spend-cap refusal skips the
   * agent for this run. Default: the workspace spend cap (live provider).
   */
  beforeBatch?: (scope: AgentScope) => Promise<void>;
  /** Stops the run once it has spent this much (USD); run again to resume. */
  maxUsd?: number;
  batchSize?: number;
}

export interface DimensionBackfillOutcome {
  embeddedChunks: number;
  remainingChunks: number;
  totalTokens: number;
  costUsd: number;
  /** Agents whose workspace reached its spend cap; run again later. */
  skippedAgents: AgentScope[];
  budgetReached: boolean;
}

export interface DimensionSwapOutcome {
  plan: DimensionMigrationPlan;
  swappedChunks: number;
  relabelledSources: number;
}

interface AgentScope {
  workspaceId: string;
  agentId: string;
}

/**
 * The plan for storing `model` at `dimensions`, embedded by the configured
 * provider. Offline vectors are lexical and keep the offline model name.
 */
export function planDimensionMigration(
  target: { model: string; dimensions: number },
  config: AiConfig = aiConfig,
): DimensionMigrationPlan {
  if (config.embeddingProvider === "unconfigured") {
    throw refusal(
      "knowledge.unsupported_embedding_model",
      "No embedding provider is configured",
    );
  }
  if (!isEmbeddingLive(config) && target.model !== OFFLINE_EMBEDDING_MODEL) {
    throw refusal(
      "knowledge.unsupported_embedding_model",
      `Offline embeddings can only be stored as "${OFFLINE_EMBEDDING_MODEL}", not "${target.model}"`,
    );
  }
  const plan = dimensionMigrationPlanSchema.safeParse({
    embeddingModel: target.model,
    embeddingDimensions: target.dimensions,
    ...configuredEmbeddingOrigin(config),
  });
  if (!plan.success) {
    throw refusal(
      "knowledge.embedding_dimension_mismatch",
      `Cannot store "${target.model}" at ${target.dimensions} dimensions: a model name and 1-${MAX_INDEXED_DIMENSIONS} dimensions (the HNSW limit) are required`,
    );
  }
  return plan.data;
}

/** The live column's size, the prepared plan, and how far the backfill is. */
export async function dimensionMigrationStatus(
  executor: Executor = db,
): Promise<DimensionMigrationStatus> {
  const plan = await readDimensionMigrationPlan(executor);
  const [counts] = z
    .array(z.object({ total: z.number(), remaining: z.number().nullable() }))
    .parse(
      await executor.execute(
        // embedding_next exists only once a plan is prepared.
        plan
          ? sql`SELECT count(*)::int AS total, (count(*) FILTER (WHERE embedding_next IS NULL))::int AS remaining FROM document_chunk`
          : sql`SELECT count(*)::int AS total, NULL::int AS remaining FROM document_chunk`,
      ),
    );
  return {
    liveDimensions: await vectorColumnDimensions(executor, "embedding"),
    plan,
    totalChunks: counts?.total ?? 0,
    remainingChunks: counts?.remaining ?? null,
    index: await nextIndexState(executor),
  };
}

/** Adds the new column, sized to the plan. Running it again is a no-op. */
export async function prepareDimensionMigration(
  plan: DimensionMigrationPlan,
  executor: Database = db,
): Promise<void> {
  const parsed = dimensionMigrationPlanSchema.parse(plan);
  const prepared = await readDimensionMigrationPlan(executor);
  if (prepared) {
    if (JSON.stringify(prepared) !== JSON.stringify(parsed)) {
      throw refusal(
        "knowledge.concurrent_modification",
        `A migration to ${describePlan(prepared)} is already prepared; abort it first`,
        HttpStatusCode.CONFLICT,
      );
    }
    return;
  }
  // The plan passed the schema (digits, model and host characters only),
  // so it is safe inside DDL, which takes no bind parameters.
  const comment = JSON.stringify(parsed).replaceAll("'", "''");
  await executor.transaction(async (tx) => {
    await tx.execute(
      sql.raw(
        `ALTER TABLE document_chunk ADD COLUMN embedding_next vector(${parsed.embeddingDimensions})`,
      ),
    );
    await tx.execute(
      sql.raw(
        `COMMENT ON COLUMN document_chunk.embedding_next IS '${comment}'`,
      ),
    );
  });
}

/**
 * Gives every chunk without one a vector from the planned model, agent by
 * agent in batches. Spend is recorded per batch before anything else, so a
 * crash never hides what the provider charged.
 */
export async function backfillDimensionMigration(
  options: DimensionBackfillOptions = {},
): Promise<DimensionBackfillOutcome> {
  const executor = options.executor ?? db;
  const plan = await requirePlan(executor);
  if (!options.embedder) assertPlanOrigin(plan);
  const embedder = options.embedder ?? createPlanEmbedder(plan);
  if (embedder.getDimensions() !== plan.embeddingDimensions) {
    throw refusal(
      "knowledge.embedding_dimension_mismatch",
      `The embedder returns ${embedder.getDimensions()} dimensions, the plan needs ${plan.embeddingDimensions}`,
    );
  }
  const beforeBatch = options.beforeBatch ?? assertWorkspaceSpendCap;
  const batchSize = options.batchSize ?? BATCH_SIZE;

  const outcome: DimensionBackfillOutcome = {
    embeddedChunks: 0,
    remainingChunks: 0,
    totalTokens: 0,
    costUsd: 0,
    skippedAgents: [],
    budgetReached: false,
  };

  const agents = z
    .array(z.object({ workspace_id: z.string(), agent_id: z.string() }))
    .parse(
      await executor.execute(sql`
        SELECT DISTINCT workspace_id, agent_id FROM document_chunk
        WHERE embedding_next IS NULL
        ORDER BY workspace_id, agent_id`),
    );

  for (const row of agents) {
    const scope = { workspaceId: row.workspace_id, agentId: row.agent_id };
    const finished = await backfillAgent(scope, {
      executor,
      plan,
      embedder,
      beforeBatch,
      batchSize,
      maxUsd: options.maxUsd,
      outcome,
    });
    if (!finished) break;
  }

  const [left] = z
    .array(z.object({ remaining: z.number() }))
    .parse(
      await executor.execute(
        sql`SELECT count(*)::int AS remaining FROM document_chunk WHERE embedding_next IS NULL`,
      ),
    );
  outcome.remainingChunks = left?.remaining ?? 0;
  return outcome;
}

/**
 * Builds the HNSW index on the new column without blocking writes. An
 * interrupted build leaves an invalid index behind; it is dropped and built
 * again.
 */
export async function buildDimensionMigrationIndex(
  executor: Database = db,
): Promise<void> {
  await requirePlan(executor);
  if ((await nextIndexState(executor)) === "invalid") {
    await executor.execute(sql.raw(`DROP INDEX CONCURRENTLY ${NEXT_INDEX}`));
  }
  await executor.execute(
    sql.raw(
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${NEXT_INDEX} ON document_chunk USING hnsw (embedding_next vector_cosine_ops)`,
    ),
  );
}

/**
 * Puts the new column in place in one transaction: the old column and its
 * HNSW index are dropped, the new column and its index take their names, and
 * every source is labelled with the plan. Refuses while any chunk lacks a new
 * vector, the index is not ready, or a worker is reading a source.
 */
export async function swapDimensionMigration(
  executor: Database = db,
): Promise<DimensionSwapOutcome> {
  return executor.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '60s'`);
    await tx.execute(
      sql`LOCK TABLE document_chunk, data_source, embedding_migration_stage IN ACCESS EXCLUSIVE MODE`,
    );
    const plan = await requirePlan(tx);

    const [state] = z
      .array(z.object({ chunks: z.number(), missing: z.number() }))
      .parse(
        await tx.execute(sql`
          SELECT count(*)::int AS chunks,
            (count(*) FILTER (WHERE embedding_next IS NULL))::int AS missing
          FROM document_chunk`),
      );
    if ((state?.missing ?? 0) > 0) {
      throw refusal(
        "knowledge.concurrent_modification",
        `${state?.missing} chunks have no new vector yet (the backfill has not reached them, or they were added since): run the backfill again`,
        HttpStatusCode.CONFLICT,
      );
    }
    if ((await nextIndexState(tx)) !== "ready") {
      throw refusal(
        "knowledge.concurrent_modification",
        "The new column has no ready HNSW index: run the index step first",
        HttpStatusCode.CONFLICT,
      );
    }
    const [jobs] = z
      .array(z.object({ reading: z.number() }))
      .parse(
        await tx.execute(
          sql`SELECT count(*)::int AS reading FROM ingestion_job WHERE status = 'processing'`,
        ),
      );
    if ((jobs?.reading ?? 0) > 0) {
      throw refusal(
        "knowledge.concurrent_modification",
        "Sources are being read: stop the worker before the swap",
        HttpStatusCode.CONFLICT,
      );
    }

    const dims = plan.embeddingDimensions;
    // Dropping the column drops its HNSW index with it.
    await tx.execute(sql`ALTER TABLE document_chunk DROP COLUMN embedding`);
    await tx.execute(
      sql`ALTER TABLE document_chunk RENAME COLUMN embedding_next TO embedding`,
    );
    await tx.execute(sql`COMMENT ON COLUMN document_chunk.embedding IS NULL`);
    await tx.execute(
      sql`ALTER TABLE document_chunk ALTER COLUMN embedding SET NOT NULL`,
    );
    await tx.execute(
      sql.raw(
        `ALTER INDEX ${NEXT_INDEX} RENAME TO document_chunk_embedding_hnsw_idx`,
      ),
    );
    // Staged vectors of an agent migration have the old size.
    await tx.execute(sql`DELETE FROM embedding_migration_stage`);
    await tx.execute(
      sql.raw(
        `ALTER TABLE embedding_migration_stage ALTER COLUMN embedding TYPE vector(${dims})`,
      ),
    );
    // Sources added before the new release starts get the new size.
    await tx.execute(
      sql.raw(
        `ALTER TABLE data_source ALTER COLUMN embedding_dimensions SET DEFAULT ${dims}`,
      ),
    );
    const relabelled = await tx.execute(sql`
      UPDATE data_source SET
        embedding_model = ${plan.embeddingModel},
        embedding_dimensions = ${dims},
        embedding_provider = ${plan.embeddingProvider},
        embedding_endpoint = ${plan.embeddingEndpoint}
      RETURNING id`);

    return {
      plan,
      swappedChunks: state?.chunks ?? 0,
      relabelledSources: relabelled.length,
    };
  });
}

/** Drops the new column (and its index); spend already recorded stays. */
export async function abortDimensionMigration(
  executor: Database = db,
): Promise<boolean> {
  if (!(await readDimensionMigrationPlan(executor))) return false;
  await executor.execute(
    sql`ALTER TABLE document_chunk DROP COLUMN embedding_next`,
  );
  return true;
}

/** The plan recorded on the new column, or null when none is prepared. */
export async function readDimensionMigrationPlan(
  executor: Executor = db,
): Promise<DimensionMigrationPlan | null> {
  const [row] = z
    .array(z.object({ dims: z.number(), plan: z.string().nullable() }))
    .parse(
      await executor.execute(sql`
        SELECT a.atttypmod AS dims, col_description(a.attrelid, a.attnum) AS plan
        FROM pg_attribute a
        WHERE a.attrelid = to_regclass('document_chunk')
          AND a.attname = 'embedding_next'
          AND NOT a.attisdropped`),
    );
  if (!row) return null;
  const plan = dimensionMigrationPlanSchema.safeParse(
    row.plan ? JSON.parse(row.plan) : null,
  );
  if (!plan.success || plan.data.embeddingDimensions !== row.dims) {
    throw refusal(
      "knowledge.concurrent_modification",
      "document_chunk.embedding_next has no valid plan: abort it and prepare again",
      HttpStatusCode.CONFLICT,
    );
  }
  return plan.data;
}

async function backfillAgent(
  scope: AgentScope,
  run: {
    executor: Database;
    plan: DimensionMigrationPlan;
    embedder: IEmbeddingProvider;
    beforeBatch: (scope: AgentScope) => Promise<void>;
    batchSize: number;
    maxUsd: number | undefined;
    outcome: DimensionBackfillOutcome;
  },
): Promise<boolean> {
  const { executor, plan, outcome } = run;
  // Each batch is charged the agent's combined price so far minus what was
  // recorded, so per-batch rounding never understates spend.
  let meteredTokens = 0;
  let meteredUsd = 0;
  let lastChunkId = "";
  for (;;) {
    const batch = z
      .array(
        z.object({
          id: z.string(),
          content: z.string(),
          heading: z.string().nullable(),
          source_name: z.string().nullable(),
          source_metadata: z.record(z.string(), z.unknown()).nullable(),
        }),
      )
      .parse(
        // #623: each chunk is re-embedded in its source's chunk-context mode.
        await executor.execute(sql`
          SELECT c.id, c.content, c.heading,
            s.name AS source_name, s.metadata AS source_metadata
          FROM document_chunk c
          LEFT JOIN data_source s ON s.id = c.source_id
          WHERE c.workspace_id = ${scope.workspaceId}
            AND c.agent_id = ${scope.agentId}
            AND c.embedding_next IS NULL
            AND c.id > ${lastChunkId}
          ORDER BY c.id
          LIMIT ${run.batchSize}`),
      );
    const lastRow = batch.at(-1);
    if (!lastRow) return true;
    lastChunkId = lastRow.id;

    try {
      await run.beforeBatch(scope);
    } catch (error) {
      if (
        error instanceof HttpException &&
        error.code === "abuse.spend_cap_exceeded"
      ) {
        outcome.skippedAgents.push(scope);
        return true;
      }
      throw error;
    }

    const embedded = await run.embedder.generateEmbeddings({
      workspaceId: scope.workspaceId,
      texts: batch.map((chunk) =>
        chunkEmbeddingText(
          chunk.content,
          { title: chunk.source_name, heading: chunk.heading },
          hasChunkContextMark(chunk.source_metadata),
        ),
      ),
      model: plan.embeddingModel,
      dimensions: plan.embeddingDimensions,
    });
    outcome.totalTokens += embedded.totalTokens;
    if (isMeteredEmbedding(embedded.model, embedded.totalTokens)) {
      meteredTokens += embedded.totalTokens;
      const usd = calculateEmbeddingCostUsd(embedded.model, meteredTokens);
      const charge = Math.max(0, usd - meteredUsd);
      meteredUsd = usd;
      outcome.costUsd += charge;
      await executor.insert(aiCostEvent).values({
        workspaceId: scope.workspaceId,
        agentId: scope.agentId,
        model: embedded.model,
        promptTokens: embedded.totalTokens,
        completionTokens: 0,
        estimatedCostUsd: charge.toFixed(6),
      });
    }

    if (embedded.model !== plan.embeddingModel) {
      throw refusal(
        "knowledge.embedding_model_mismatch",
        `Expected embeddings from "${plan.embeddingModel}", got "${embedded.model}"`,
      );
    }
    if (embedded.embeddings.length !== batch.length) {
      throw refusal(
        "knowledge.embedding_dimension_mismatch",
        "Embedding count mismatch during the dimension migration",
      );
    }
    const rows = batch.map((chunk, i) => {
      const vector = embedded.embeddings[i]?.embedding ?? [];
      if (vector.length !== plan.embeddingDimensions) {
        throw refusal(
          "knowledge.embedding_dimension_mismatch",
          `Embedding dimension mismatch: expected ${plan.embeddingDimensions}, got ${vector.length}`,
        );
      }
      return sql`(${chunk.id}::text, ${`[${vector.join(",")}]`}::vector)`;
    });
    // A chunk deleted or re-read meanwhile is simply not updated.
    const updated = await executor.execute(sql`
      UPDATE document_chunk AS dc SET embedding_next = v.embedding
      FROM (VALUES ${sql.join(rows, sql`, `)}) AS v(id, embedding)
      WHERE dc.id = v.id AND dc.embedding_next IS NULL
      RETURNING dc.id`);
    outcome.embeddedChunks += updated.length;

    if (run.maxUsd !== undefined && outcome.costUsd >= run.maxUsd) {
      outcome.budgetReached = true;
      return false;
    }
  }
}

async function requirePlan(
  executor: Executor,
): Promise<DimensionMigrationPlan> {
  const plan = await readDimensionMigrationPlan(executor);
  if (!plan) {
    throw refusal(
      "knowledge.concurrent_modification",
      "No dimension migration is prepared: run the prepare step first",
      HttpStatusCode.CONFLICT,
    );
  }
  return plan;
}

/** The backfill must embed where the plan says the vectors come from. */
function assertPlanOrigin(plan: DimensionMigrationPlan): void {
  const origin = configuredEmbeddingOrigin();
  if (
    origin.embeddingProvider !== plan.embeddingProvider ||
    origin.embeddingEndpoint !== plan.embeddingEndpoint
  ) {
    throw refusal(
      "knowledge.embedding_provenance_mismatch",
      `The plan embeds via ${plan.embeddingProvider}${plan.embeddingEndpoint ? ` at ${plan.embeddingEndpoint}` : ""}, but this process is configured for ${origin.embeddingProvider}${origin.embeddingEndpoint ? ` at ${origin.embeddingEndpoint}` : ""}`,
      HttpStatusCode.CONFLICT,
    );
  }
}

function createPlanEmbedder(plan: DimensionMigrationPlan): IEmbeddingProvider {
  return plan.embeddingProvider === "openai"
    ? createOpenAIEmbeddingProvider(
        plan.embeddingModel,
        plan.embeddingDimensions,
      )
    : createDeterministicEmbeddingProvider(plan.embeddingDimensions);
}

async function assertWorkspaceSpendCap(scope: AgentScope): Promise<void> {
  if (!isEmbeddingLive()) return;
  const { assertWorkspaceSpendCap: assertCap } =
    await import("../abuse/service");
  await assertCap({ ...scope, channel: "knowledge_migrate" });
}

async function vectorColumnDimensions(
  executor: Executor,
  column: string,
): Promise<number | null> {
  const [row] = z.array(z.object({ dims: z.number() })).parse(
    await executor.execute(sql`
        SELECT a.atttypmod AS dims FROM pg_attribute a
        WHERE a.attrelid = to_regclass('document_chunk')
          AND a.attname = ${column}
          AND NOT a.attisdropped`),
  );
  return row ? row.dims : null;
}

async function nextIndexState(
  executor: Executor,
): Promise<DimensionMigrationStatus["index"]> {
  const [row] = z.array(z.object({ valid: z.boolean() })).parse(
    await executor.execute(sql`
        SELECT i.indisvalid AS valid FROM pg_index i
        WHERE i.indexrelid = to_regclass(${NEXT_INDEX})
          AND i.indrelid = to_regclass('document_chunk')`),
  );
  if (!row) return "missing";
  return row.valid ? "ready" : "invalid";
}

function describePlan(plan: DimensionMigrationPlan): string {
  return `${plan.embeddingModel} at ${plan.embeddingDimensions} dimensions`;
}

function refusal(
  code: string,
  message: string,
  status: HttpStatusCode = HttpStatusCode.UNPROCESSABLE_ENTITY,
): HttpException {
  return new HttpException(status, { code, message });
}
