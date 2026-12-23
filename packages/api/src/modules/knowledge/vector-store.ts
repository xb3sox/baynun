import * as z from "zod";

import { and, eq, inArray, sql } from "@workspace/db";
import {
  dataSource,
  documentChunk,
  EMBEDDING_VECTOR_DIMENSIONS,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  assertWorkspaceId,
  textSearchQuerySchema,
  vectorSearchQuerySchema,
} from "../core/contracts";

import type {
  IVectorStore,
  TextSearchQuery,
  VectorPoint,
  VectorSearchQuery,
  VectorSearchResult,
} from "../core/contracts";
import type { SQL } from "@workspace/db";

const rawChunkRowSchema = z.object({
  chunk_id: z.string(),
  source_id: z.string(),
  source_name: z.string(),
  content: z.string(),
  page_number: z.number().nullable(),
  heading: z.string().nullable(),
  source_date: z.string().nullable().optional(),
});

const rawHybridRowSchema = rawChunkRowSchema.extend({
  dense_score: z.number(),
  rrf_score: z.number(),
});

function toSearchResult(
  row: z.infer<typeof rawChunkRowSchema>,
  score: number,
): VectorSearchResult {
  return {
    chunkId: row.chunk_id,
    score,
    content: row.content,
    pageNumber: row.page_number ?? undefined,
    heading: row.heading ?? undefined,
    sourceId: row.source_id,
    sourceName: row.source_name,
    ...(row.source_date ? { sourceDate: row.source_date } : {}),
  };
}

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
/**
 * kb_search_query() drops question words, so a short question is down to its
 * topic: "How much is the annual plan?" is "annual plan", which a refunds
 * passage holds too (#982). With fewer than four words that stays
 * common; the numbers are in "Text-only search", docs/fixtures/README.md.
 */
const TEXT_ONLY_MIN_WORDS = 4;
/** Contractions: function words that splitting at "'" would make a word of. */
const CONTRACTION = /[a-z]+n['’]t\b|['’](?:s|re|ve|ll|d|m)\b/gi;
/**
 * They must also stand together, in two or three sentences: a long chunk
 * holds enough unrelated words to cover an off-topic question. Windows
 * overlap by half, whatever the text's line breaks or punctuation.
 */
const TEXT_ONLY_PASSAGE_CHARS = 300;
/** Chunks whose passages are checked, closest words first. */
const TEXT_ONLY_CANDIDATES = 20;

export interface WorkspaceVectorStore extends IVectorStore {
  deleteSourceRecord(workspaceId: string, sourceId: string): Promise<void>;
  deleteChunksByIds(workspaceId: string, chunkIds: string[]): Promise<void>;
}

/** The rows a search may read: one agent's ready sources in one workspace. */
function tenantScope(
  query: Pick<TextSearchQuery, "workspaceId" | "agentId" | "sourceIds">,
): SQL {
  const sourceFilter =
    query.sourceIds && query.sourceIds.length > 0
      ? sql`AND dc.source_id IN (${sql.join(
          query.sourceIds.map((id) => sql`${id}`),
          sql`, `,
        )})`
      : sql``;
  return sql`dc.workspace_id = ${query.workspaceId}
            AND dc.agent_id = ${query.agentId}
            AND ds.status = 'ready'
            ${sourceFilter}`;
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

      // Vectors from another embedding model live in another space: never
      // rank them against this query vector, in either leg.
      const modelFilter = parsed.embeddingModel
        ? sql`AND ds.embedding_model = ${parsed.embeddingModel}`
        : sql``;

      const tenantFilter = sql`
            ${tenantScope(parsed)}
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
        ...toSearchResult(row, row.rrf_score),
        denseScore: row.dense_score,
      }));
    },

    /**
     * Without a vector there is no similarity to hold against the refusal
     * threshold, so a chunk counts only when one passage of it holds EVERY
     * content word of the question, and the question has at least
     * TEXT_ONLY_MIN_WORDS of them (#982). Weaker matches are not returned at
     * all. The words can still stand in a passage that does not answer the
     * question: "Text-only search" in docs/fixtures/README.md has the rate.
     */
    async searchText(query: TextSearchQuery): Promise<VectorSearchResult[]> {
      assertWorkspaceId(query.workspaceId);
      const parsed = textSearchQuerySchema.parse(query);
      const words = parsed.queryText
        .replace(CONTRACTION, " ")
        .split(/[^\p{L}\p{M}\p{N}]+/u)
        .filter((word) => word.length > 0)
        .join(" ");
      if (!words) return [];

      // kb_search_query() of one word is its spelling, prefix and stem
      // variants ORed, or NULL for a function word. Two forms of one word
      // ("refund refunds") share their shortest variant and count once.
      const rawRows = await db.execute(sql`
        WITH question AS (
          SELECT
            string_agg(DISTINCT '(' || word_query::text || ')', ' & ')::tsquery AS q
          FROM (
            SELECT
              kb_search_query(word) AS word_query,
              (
                SELECT lexeme
                FROM unnest(tsvector_to_array(kb_search_document(word))) AS lexeme
                ORDER BY length(lexeme), lexeme
                LIMIT 1
              ) AS word_key
            FROM regexp_split_to_table(${words}, ' ') AS word
          ) w
          WHERE word_query IS NOT NULL
          HAVING count(DISTINCT word_key) >= ${TEXT_ONLY_MIN_WORDS}
        ),
        candidates AS MATERIALIZED (
          SELECT
            dc.id AS chunk_id,
            dc.source_id,
            ds.name AS source_name,
            dc.content,
            dc.page_number,
            dc.heading,
            to_char(COALESCE(ds.last_synced_at, ds.created_at), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS source_date,
            ds.type::text = 'qa' AS is_qa,
            ts_rank_cd(dc.fts, question.q) AS rank,
            question.q
          FROM document_chunk dc
          INNER JOIN data_source ds ON ds.id = dc.source_id
          CROSS JOIN question
          WHERE ${tenantScope(parsed)}
            AND dc.fts @@ question.q
          ORDER BY rank DESC, is_qa DESC, dc.id
          LIMIT ${TEXT_ONLY_CANDIDATES}
        )
        SELECT
          chunk_id, source_id, source_name, content, page_number, heading,
          source_date
        FROM candidates
        WHERE EXISTS (
          SELECT 1
          FROM generate_series(1, length(content), ${TEXT_ONLY_PASSAGE_CHARS / 2}::int) AS start
          -- The words cut at either end are dropped: half of one can be
          -- another word.
          WHERE kb_search_document(regexp_replace(
            substr(' ' || content || ' ', start, ${TEXT_ONLY_PASSAGE_CHARS}::int + 2),
            '^\\S*\\s|\\s\\S*$', '', 'g'
          )) @@ q
        )
        ORDER BY rank DESC, is_qa DESC, chunk_id
        LIMIT ${parsed.limit}
      `);

      // The score is exactly the caller's bar, never above it: the chunk is
      // accepted, but a source later scaled down for redacted text
      // (screenRetrievedChunks) falls below and is refused. No denseScore:
      // nothing was compared.
      return z
        .array(rawChunkRowSchema)
        .parse(rawRows)
        .map((row) => toSearchResult(row, parsed.scoreThreshold));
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
