import * as z from "zod";

import { and, eq, inArray, sql } from "@workspace/db";
import {
  dataSource,
  documentChunk,
  EMBEDDING_VECTOR_DIMENSIONS,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { assertWorkspaceId, vectorSearchQuerySchema } from "../core/contracts";

import type {
  IVectorStore,
  VectorPoint,
  VectorSearchQuery,
  VectorSearchResult,
} from "../core/contracts";

const rawHybridRowSchema = z.object({
  chunk_id: z.string(),
  source_id: z.string(),
  source_name: z.string(),
  content: z.string(),
  page_number: z.number().nullable(),
  heading: z.string().nullable(),
  source_date: z.string().nullable().optional(),
  dense_score: z.number(),
  rrf_score: z.number(),
});

export const DEFAULT_VECTOR_DIMENSIONS = EMBEDDING_VECTOR_DIMENSIONS;
/** Floor for hnsw.ef_search; pgvector's default is 40. */
const HNSW_EF_SEARCH = 100;
/**
 * Tenants with at most this many chunks skip the HNSW walk and are ranked
 * exactly: cheap at this size, and the result no longer depends on other
 * tenants' rows in the shared graph (#763). Kept below the 200-chunk tenant
 * in hybrid-tenant-recall.test.ts so its forced-plan case still walks the
 * index.
 */
const EXACT_SCAN_MAX_ROWS = 100;
/** Points per UPDATE … FROM (VALUES …) statement. */
const UPSERT_BATCH_SIZE = 200;

export interface WorkspaceVectorStore extends IVectorStore {
  deleteSourceRecord(workspaceId: string, sourceId: string): Promise<void>;
  deleteChunksByIds(workspaceId: string, chunkIds: string[]): Promise<void>;
}

export function createPgVectorStore(
  options: { expectedDimensions?: number } = {},
): WorkspaceVectorStore {
  const expectedDims = options.expectedDimensions ?? DEFAULT_VECTOR_DIMENSIONS;
  return {
    async upsert(workspaceId: string, points: VectorPoint[]): Promise<void> {
      assertWorkspaceId(workspaceId);
      if (points.length === 0) return;

      for (const point of points) {
        if (point.payload.workspaceId !== workspaceId) {
          throw new Error("Cross-workspace vector upsert blocked");
        }
        if (point.vector.length !== expectedDims) {
          throw new Error(
            `Embedding dimension mismatch: expected ${expectedDims}, got ${point.vector.length}`,
          );
        }
      }

      // One UPDATE … FROM (VALUES …) per batch instead of one per point.
      await db.transaction(async (tx) => {
        for (let i = 0; i < points.length; i += UPSERT_BATCH_SIZE) {
          const rows = points
            .slice(i, i + UPSERT_BATCH_SIZE)
            .map(
              (point) =>
                sql`(${point.payload.chunkId}::text, ${`[${point.vector.join(",")}]`}::vector)`,
            );
          await tx.execute(sql`
            UPDATE ${documentChunk} AS dc
            SET embedding = v.embedding
            FROM (VALUES ${sql.join(rows, sql`, `)}) AS v(id, embedding)
            WHERE dc.id = v.id AND dc.workspace_id = ${workspaceId}
          `);
        }
      });
    },

    async search(query: VectorSearchQuery): Promise<VectorSearchResult[]> {
      assertWorkspaceId(query.workspaceId);
      const parsed = vectorSearchQuerySchema.parse(query);
      if (parsed.denseVector.length !== expectedDims) {
        throw new Error(
          `Embedding dimension mismatch: expected ${expectedDims}, got ${parsed.denseVector.length}`,
        );
      }
      const vectorLiteral = `[${parsed.denseVector.join(",")}]`;
      const candidateLimit = Math.max(parsed.limit * 4, 20);
      const trimmedText = parsed.queryText?.trim() ?? "";

      const sourceFilter =
        parsed.sourceIds && parsed.sourceIds.length > 0
          ? sql`AND dc.source_id IN (${sql.join(
              parsed.sourceIds.map((id) => sql`${id}`),
              sql`, `,
            )})`
          : sql``;

      // Vectors from another embedding model live in another space: never
      // rank them against this query vector, in either leg.
      const modelFilter = parsed.embeddingModel
        ? sql`AND ds.embedding_model = ${parsed.embeddingModel}`
        : sql``;

      const tenantFilter = sql`
            dc.workspace_id = ${parsed.workspaceId}
            AND dc.agent_id = ${parsed.agentId}
            AND ds.status = 'ready'
            ${sourceFilter}
            ${modelFilter}`;

      // kb_search_query() (migration 0033) normalises the question exactly
      // like the stored dc.fts vector and ORs its content words.
      const ftsCte = trimmedText
        ? sql`,
        fts_query AS (SELECT kb_search_query(${trimmedText}) AS q),
        fts_ranked AS (
          SELECT
            dc.id,
            dc.source_id,
            ds.name AS source_name,
            dc.content,
            dc.page_number,
            dc.heading,
            ds.type::text AS source_type,
            COALESCE(ds.last_synced_at, ds.created_at) AS source_date,
            COALESCE(1 - NULLIF(dc.embedding <=> ${vectorLiteral}::vector, 'NaN'::float8), 0)::float8 AS dense_score,
            ts_rank_cd(dc.fts, fq.q) AS fts_score
          FROM document_chunk dc
          INNER JOIN data_source ds ON ds.id = dc.source_id
          CROSS JOIN fts_query fq
          WHERE ${tenantFilter}
            AND dc.fts @@ fq.q
          ORDER BY fts_score DESC, dc.id
          LIMIT ${candidateLimit}
        ),
        fts_candidates AS (
          SELECT
            id, source_id, source_name, content, page_number, heading,
            source_type, source_date, dense_score,
            ROW_NUMBER() OVER (ORDER BY fts_score DESC, id) AS fts_rank
          FROM fts_ranked
        )`
        : sql`,
        fts_candidates AS (
          SELECT
            NULL::text AS id,
            NULL::text AS source_id,
            NULL::text AS source_name,
            NULL::text AS content,
            NULL::int AS page_number,
            NULL::text AS heading,
            NULL::text AS source_type,
            NULL::timestamp AS source_date,
            0.0::float8 AS dense_score,
            0::bigint AS fts_rank
          WHERE false
        )`;

      // The HNSW index is global across tenants, so the tenant filter is
      // applied while the index is walked. Without iterative scan pgvector
      // stops after ef_search neighbours and a small tenant behind a big one
      // gets few or no rows. relaxed_order keeps walking until LIMIT rows pass
      // the filter, but only up to hnsw.max_scan_tuples, so dense_exact
      // re-runs the leg exactly whenever dense_ann comes back short (the
      // tenant has fewer rows than the limit, or the walk hit its budget).
      // A tenant with at most EXACT_SCAN_MAX_ROWS chunks skips the walk and
      // is ranked exactly: an approximate page depends on other tenants'
      // rows in the graph, so the same query could rank differently.
      // "+ 0" keeps the planner off the HNSW index there: it ranks the
      // tenant's own rows via the (workspace_id, agent_id) index. Relaxed
      // order can be slightly out of order, so ranks re-sort on "distance + 0"
      // (a bare "distance" could reuse the CTE's claimed ordering).
      // SET LOCAL needs a transaction; set_config(..., true) is its
      // parameterisable form.
      const rawRows = await db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('hnsw.iterative_scan', 'relaxed_order', true), set_config('hnsw.ef_search', ${String(Math.max(candidateLimit, HNSW_EF_SEARCH))}, true)`,
        );
        return tx.execute(sql`
        WITH tenant_size AS MATERIALIZED (
          SELECT count(*) AS n FROM (
            SELECT 1 FROM document_chunk dc
            INNER JOIN data_source ds ON ds.id = dc.source_id
            WHERE ${tenantFilter}
            LIMIT ${EXACT_SCAN_MAX_ROWS + 1}
          ) t
        ),
        dense_ann AS MATERIALIZED (
          SELECT
            dc.id, dc.source_id, ds.name AS source_name, dc.content,
            dc.page_number, dc.heading, ds.type::text AS source_type,
            COALESCE(ds.last_synced_at, ds.created_at) AS source_date,
            dc.embedding <=> ${vectorLiteral}::vector AS distance
          FROM document_chunk dc
          INNER JOIN data_source ds ON ds.id = dc.source_id
          WHERE (SELECT n FROM tenant_size) > ${EXACT_SCAN_MAX_ROWS}
            AND ${tenantFilter}
          ORDER BY dc.embedding <=> ${vectorLiteral}::vector ASC
          LIMIT ${candidateLimit}
        ),
        dense_exact AS MATERIALIZED (
          SELECT
            dc.id, dc.source_id, ds.name AS source_name, dc.content,
            dc.page_number, dc.heading, ds.type::text AS source_type,
            COALESCE(ds.last_synced_at, ds.created_at) AS source_date,
            (dc.embedding <=> ${vectorLiteral}::vector) + 0 AS distance
          FROM document_chunk dc
          INNER JOIN data_source ds ON ds.id = dc.source_id
          WHERE (
              (SELECT n FROM tenant_size) <= ${EXACT_SCAN_MAX_ROWS}
              OR (SELECT count(*) FROM dense_ann) < ${candidateLimit}
            )
            AND ${tenantFilter}
          ORDER BY (dc.embedding <=> ${vectorLiteral}::vector) + 0 ASC, dc.id
          LIMIT ${candidateLimit}
        ),
        dense_raw AS (
          SELECT * FROM dense_exact
          UNION ALL
          SELECT * FROM dense_ann WHERE NOT EXISTS (SELECT 1 FROM dense_exact)
        ),
        dense_candidates AS (
          SELECT
            id, source_id, source_name, content, page_number, heading,
            source_type, source_date,
            -- a zero vector has NaN cosine distance; score it 0, not NaN
            COALESCE(1 - NULLIF(distance, 'NaN'::float8), 0)::float8 AS dense_score,
            ROW_NUMBER() OVER (ORDER BY distance + 0 ASC, id) AS dense_rank
          FROM dense_raw
        )
        ${ftsCte}
        SELECT
          COALESCE(d.id, f.id) AS chunk_id,
          COALESCE(d.source_id, f.source_id) AS source_id,
          COALESCE(d.source_name, f.source_name) AS source_name,
          COALESCE(d.content, f.content) AS content,
          COALESCE(d.page_number, f.page_number) AS page_number,
          COALESCE(d.heading, f.heading) AS heading,
          -- UTC like every stored timestamp; ISO so callers can compare it.
          to_char(COALESCE(d.source_date, f.source_date), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS source_date,
          COALESCE(d.dense_score, f.dense_score)::float8 AS dense_score,
          (
            COALESCE(1.0 / (60.0 + d.dense_rank), 0.0) +
            COALESCE(1.0 / (60.0 + f.fts_rank), 0.0)
          )::float8 AS rrf_score
        FROM dense_candidates d
        FULL OUTER JOIN fts_candidates f ON f.id = d.id
        WHERE COALESCE(d.dense_score, f.dense_score) >= ${parsed.scoreThreshold}
          OR (
            f.fts_rank IS NOT NULL
            AND COALESCE(d.dense_score, f.dense_score) >= ${Math.max(parsed.scoreThreshold * 0.5, 0.1)}
          )
        -- On a tie a Q&A answer, written for exactly this kind of question,
        -- comes before free text; the id makes any remaining tie stable.
        ORDER BY
          rrf_score DESC,
          (COALESCE(d.source_type, f.source_type) = 'qa') DESC,
          dense_score DESC,
          COALESCE(d.id, f.id)
        LIMIT ${parsed.limit}
      `);
      });

      const rows = z.array(rawHybridRowSchema).parse(rawRows);

      return rows.map((row) => ({
        chunkId: row.chunk_id,
        score: row.rrf_score,
        denseScore: row.dense_score,
        content: row.content,
        pageNumber: row.page_number ?? undefined,
        heading: row.heading ?? undefined,
        sourceId: row.source_id,
        sourceName: row.source_name,
        ...(row.source_date ? { sourceDate: row.source_date } : {}),
      }));
    },

    async deleteBySource(workspaceId: string, sourceId: string): Promise<void> {
      assertWorkspaceId(workspaceId);
      await db
        .delete(documentChunk)
        .where(
          and(
            eq(documentChunk.workspaceId, workspaceId),
            eq(documentChunk.sourceId, sourceId),
          ),
        );
    },

    async deleteByWorkspace(workspaceId: string): Promise<void> {
      assertWorkspaceId(workspaceId);
      await db
        .delete(documentChunk)
        .where(eq(documentChunk.workspaceId, workspaceId));
    },

    async deleteSourceRecord(
      workspaceId: string,
      sourceId: string,
    ): Promise<void> {
      assertWorkspaceId(workspaceId);
      await db
        .delete(dataSource)
        .where(
          and(
            eq(dataSource.workspaceId, workspaceId),
            eq(dataSource.id, sourceId),
          ),
        );
    },

    async deleteChunksByIds(
      workspaceId: string,
      chunkIds: string[],
    ): Promise<void> {
      assertWorkspaceId(workspaceId);
      if (chunkIds.length === 0) return;
      await db
        .delete(documentChunk)
        .where(
          and(
            eq(documentChunk.workspaceId, workspaceId),
            inArray(documentChunk.id, chunkIds),
          ),
        );
    },
  };
}
