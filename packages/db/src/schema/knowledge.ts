import { relations, sql } from "drizzle-orm";
import {
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import {
  createInsertSchema,
  createSelectSchema,
  createUpdateSchema,
} from "../lib/zod";
import { agent } from "./agents";
import { organization } from "./auth";

import type { SQL } from "drizzle-orm";
import type * as z from "zod";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export const dataSourceTypeEnum = pgEnum("data_source_type", [
  "file",
  "url",
  "text",
  "qa",
]);

export const dataSourceStatusEnum = pgEnum("data_source_status", [
  "pending",
  "indexing",
  "ready",
  "failed",
]);

export const ingestionJobStatusEnum = pgEnum("ingestion_job_status", [
  "queued",
  "processing",
  "completed",
  "failed",
]);

/**
 * What a job does: crawl a website, read a stored file, index text kept in
 * the job's payload, or move an agent's vectors to another embedding model.
 */
export const ingestionJobTypeEnum = pgEnum("ingestion_job_type", [
  "crawl",
  "file",
  "inline",
  "migrate",
]);

/**
 * The database clock (UTC, like the timestamps written from JS). A source's
 * updatedAt and a failed job's completedAt are compared to tell whether a
 * failed refresh is still the source's latest outcome, so both come from this
 * one clock, never from the clocks of different API and worker machines.
 * clock_timestamp() is the time of the write itself, not of the start of its
 * transaction (now()), so a write that lands later is never stamped earlier.
 */
export const dbClockUtc = (): SQL =>
  sql`(clock_timestamp() AT TIME ZONE 'utc')`;

/**
 * Size of the stored vectors. Changing it is a data migration first
 * (docs/runbooks/embedding-dimension-migration.md), then this constant.
 */
export const EMBEDDING_VECTOR_DIMENSIONS = 1536;

export const dataSource = pgTable(
  "data_source",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    type: dataSourceTypeEnum().notNull(),
    name: text().notNull(),
    status: dataSourceStatusEnum().notNull().default("pending"),
    storagePath: text(),
    contentHash: text().notNull(),
    embeddingModel: text().notNull().default("text-embedding-3-small"),
    embeddingDimensions: integer()
      .notNull()
      .default(EMBEDDING_VECTOR_DIMENSIONS),
    /**
     * Where the stored vectors were embedded (issue #199): "openai" (any
     * OpenAI-compatible API) or "offline", and the API host (null offline).
     * Null provider: unknown, so never reused or queried.
     */
    embeddingProvider: text(),
    embeddingEndpoint: text(),
    totalTokens: integer().notNull().default(0),
    totalChunks: integer().notNull().default(0),
    lastSyncedAt: timestamp(),
    syncSchedule: text(),
    metadata: jsonb().$type<Record<string, unknown>>(),
    /**
     * The text of a pasted article (`text` source), kept as written so the
     * help center can show it: chunks overlap and are not the article (#520).
     */
    articleBody: text(),
    /** The item's address in the workspace help center (#520). */
    publicSlug: text(),
    /** Set while the item is published in the help center; null is hidden. */
    publishedAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp().notNull().$onUpdate(dbClockUtc),
  },
  (t) => [
    index("data_source_workspace_agent_idx").on(t.workspaceId, t.agentId),
    index("data_source_content_hash_idx").on(t.workspaceId, t.contentHash),
    // A source's date for recency ranking (#939): its last re-sync.
    index("data_source_workspace_agent_synced_idx").on(
      t.workspaceId,
      t.agentId,
      t.lastSyncedAt,
    ),
    // One help center address per item within a workspace; kept while
    // unpublished so publishing again keeps the link.
    uniqueIndex("data_source_workspace_public_slug_idx")
      .on(t.workspaceId, t.publicSlug)
      .where(sql`${t.publicSlug} is not null`),
  ],
);

export const documentChunk = pgTable(
  "document_chunk",
  {
    id: text().primaryKey().$defaultFn(generateId),
    sourceId: text()
      .notNull()
      .references(() => dataSource.id, { onDelete: "cascade" }),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    chunkIndex: integer().notNull(),
    content: text().notNull(),
    tokenCount: integer().notNull(),
    pageNumber: integer(),
    heading: text(),
    embedding: vector({ dimensions: EMBEDDING_VECTOR_DIMENSIONS }).notNull(),
    // Arabic-normalised `simple` vector plus English stems of the Latin
    // text. kb_search_document() is defined in migration 0033 and must stay
    // in step with kb_search_query(), which builds the query side.
    fts: tsvector().generatedAlwaysAs(
      (): SQL => sql`kb_search_document(content)`,
    ),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    index("document_chunk_source_idx").on(t.sourceId),
    index("document_chunk_workspace_agent_idx").on(t.workspaceId, t.agentId),
    index("document_chunk_embedding_hnsw_idx").using(
      "hnsw",
      t.embedding.op("vector_cosine_ops"),
    ),
    index("document_chunk_fts_gin_idx").using("gin", t.fts),
  ],
);

export const ingestionJob = pgTable(
  "ingestion_job",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Null only for an agent-wide job (embedding migration). */
    sourceId: text().references(() => dataSource.id, { onDelete: "cascade" }),
    /** Set for an agent-wide job (embedding migration). */
    agentId: text().references(() => agent.id, { onDelete: "cascade" }),
    type: ingestionJobTypeEnum().notNull().default("file"),
    /** Inline text to index, or the migration target; read by the worker. */
    payload: jsonb().$type<Record<string, unknown>>(),
    idempotencyKey: text().notNull(),
    status: ingestionJobStatusEnum().notNull().default("queued"),
    attempts: integer().notNull().default(0),
    errorMessage: text(),
    startedAt: timestamp(),
    /** Refreshed while a worker holds the job; the reaper reads this lease. */
    heartbeatAt: timestamp(),
    /** A retried job is not claimed before this (exponential backoff). */
    nextAttemptAt: timestamp(),
    completedAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    index("ingestion_job_source_idx").on(t.sourceId),
    index("ingestion_job_status_idx").on(t.status),
    // One queued or running job per source, and one migration per agent.
    uniqueIndex("ingestion_job_one_active_per_source_idx")
      .on(t.sourceId)
      .where(sql`${t.status} in ('queued', 'processing')`),
    uniqueIndex("ingestion_job_one_active_migrate_per_agent_idx")
      .on(t.agentId)
      .where(
        sql`${t.type} = 'migrate' and ${t.status} in ('queued', 'processing')`,
      ),
  ],
);

/**
 * New vectors of an embedding migration, written batch by batch so the
 * worker never holds an agent's chunks in memory. The finished migration
 * swaps them in with one statement; a retried attempt resumes from them.
 */
export const embeddingMigrationStage = pgTable(
  "embedding_migration_stage",
  {
    jobId: text()
      .notNull()
      .references(() => ingestionJob.id, { onDelete: "cascade" }),
    chunkId: text()
      .notNull()
      .references(() => documentChunk.id, { onDelete: "cascade" }),
    embedding: vector({ dimensions: EMBEDDING_VECTOR_DIMENSIONS }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.jobId, t.chunkId] })],
);

export const dataSourceRelations = relations(dataSource, ({ many, one }) => ({
  workspace: one(organization, {
    fields: [dataSource.workspaceId],
    references: [organization.id],
  }),
  agent: one(agent, {
    fields: [dataSource.agentId],
    references: [agent.id],
  }),
  chunks: many(documentChunk),
  jobs: many(ingestionJob),
}));

export const documentChunkRelations = relations(documentChunk, ({ one }) => ({
  source: one(dataSource, {
    fields: [documentChunk.sourceId],
    references: [dataSource.id],
  }),
  workspace: one(organization, {
    fields: [documentChunk.workspaceId],
    references: [organization.id],
  }),
  agent: one(agent, {
    fields: [documentChunk.agentId],
    references: [agent.id],
  }),
}));

export const ingestionJobRelations = relations(ingestionJob, ({ one }) => ({
  workspace: one(organization, {
    fields: [ingestionJob.workspaceId],
    references: [organization.id],
  }),
  source: one(dataSource, {
    fields: [ingestionJob.sourceId],
    references: [dataSource.id],
  }),
}));

export const insertDataSourceSchema = createInsertSchema(dataSource);
export const selectDataSourceSchema = createSelectSchema(dataSource);
export const updateDataSourceSchema = createUpdateSchema(dataSource);

export const insertIngestionJobSchema = createInsertSchema(ingestionJob);
export const selectIngestionJobSchema = createSelectSchema(ingestionJob);
export const updateIngestionJobSchema = createUpdateSchema(ingestionJob);

export type SelectDataSource = z.infer<typeof selectDataSourceSchema>;
export type InsertDataSource = z.infer<typeof insertDataSourceSchema>;
export type SelectIngestionJob = z.infer<typeof selectIngestionJobSchema>;
export type InsertIngestionJob = z.infer<typeof insertIngestionJobSchema>;
