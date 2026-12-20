import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { sql } from "@workspace/db";
import { createDatabase, db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import {
  OFFLINE_EMBEDDING_MODEL,
  resolveAiConfig,
} from "../modules/ai/provider";
import {
  abortDimensionMigration,
  backfillDimensionMigration,
  buildDimensionMigrationIndex,
  dimensionMigrationStatus,
  planDimensionMigration,
  prepareDimensionMigration,
  swapDimensionMigration,
} from "../modules/knowledge/dimension-migration";
import { createDeterministicEmbeddingProvider } from "../modules/knowledge/embeddings";

import type { IEmbeddingProvider } from "../modules/core/contracts";

/**
 * Issue #199: moving every stored vector to another size. The steps change
 * document_chunk's columns, so they run on copies of the tables in a schema
 * of their own (search_path), never on the tables other tests share.
 */

const SCHEMA = `dimtest_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const TABLES = [
  "data_source",
  "document_chunk",
  "embedding_migration_stage",
  "ingestion_job",
  "ai_cost_event",
];
const TARGET_MODEL = "text-embedding-3-small";
const openai = resolveAiConfig({ OPENAI_API_KEY: "k" });

/** 1,024-dimension lexical vectors, reported (and priced) as a live model. */
function createTargetEmbedder(dimensions: number): IEmbeddingProvider {
  const lexical = createDeterministicEmbeddingProvider(dimensions);
  return {
    getDimensions: () => dimensions,
    async generateEmbeddings(input) {
      const out = await lexical.generateEmbeddings({
        ...input,
        model: undefined,
      });
      return { ...out, model: TARGET_MODEL };
    },
  };
}

const spendCapReached = () =>
  new HttpException(HttpStatusCode.PAYMENT_REQUIRED, {
    code: "abuse.spend_cap_exceeded",
  });

describe("stored-dimension migration (isolated tables)", () => {
  let isolated: ReturnType<typeof createDatabase>;
  const chunkIds = new Map<string, string>();

  async function insertChunk(
    workspaceId: string,
    agentId: string,
    content: string,
  ): Promise<string> {
    const id = `chk_${chunkIds.size}_${Math.random().toString(36).slice(2, 8)}`;
    const vector = Array.from({ length: 1536 }, (_, i) =>
      i === chunkIds.size ? 1 : 0,
    );
    await isolated.execute(sql`
      INSERT INTO document_chunk
        (id, source_id, workspace_id, agent_id, chunk_index, content, token_count, embedding)
      VALUES (${id}, ${`src_${agentId}`}, ${workspaceId}, ${agentId}, 0, ${content}, 8, ${`[${vector.join(",")}]`}::vector)`);
    chunkIds.set(content, id);
    return id;
  }

  async function columnType(table: string, column: string) {
    const rows = z
      .array(z.object({ type: z.string(), notnull: z.boolean() }))
      .parse(
        await isolated.execute(sql`
          SELECT format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull
          FROM pg_attribute a
          WHERE a.attrelid = to_regclass(${table})
            AND a.attname = ${column} AND NOT a.attisdropped`),
      );
    return rows[0];
  }

  async function costEvents() {
    return z
      .array(
        z.object({
          workspace_id: z.string(),
          agent_id: z.string(),
          model: z.string(),
          usd: z.number(),
        }),
      )
      .parse(
        await isolated.execute(
          sql`SELECT workspace_id, agent_id, model, estimated_cost_usd::float8 AS usd FROM ai_cost_event ORDER BY workspace_id, agent_id`,
        ),
      );
  }

  beforeAll(async () => {
    await db.execute(sql.raw(`CREATE SCHEMA ${SCHEMA}`));
    for (const table of TABLES) {
      await db.execute(
        sql.raw(
          `CREATE TABLE ${SCHEMA}.${table} (LIKE public.${table} INCLUDING DEFAULTS INCLUDING GENERATED)`,
        ),
      );
    }
    await db.execute(
      sql.raw(
        `CREATE INDEX document_chunk_embedding_hnsw_idx ON ${SCHEMA}.document_chunk USING hnsw (embedding vector_cosine_ops)`,
      ),
    );
    isolated = createDatabase(undefined, {
      max: 1,
      // The concurrent index build waits for other tests' transactions.
      connection: { search_path: `${SCHEMA},public`, lock_timeout: 60_000 },
    });

    for (const [workspaceId, agentId, contents] of [
      [
        "org_a",
        "agt_a1",
        [
          "refund policy annual",
          "shipping times riyadh",
          "warranty screen repair",
        ],
      ],
      ["org_a", "agt_a2", ["opening hours ramadan"]],
      ["org_b", "agt_b1", ["parking near branch", "loyalty points expiry"]],
    ] as const) {
      await isolated.execute(sql`
        INSERT INTO data_source (id, workspace_id, agent_id, type, name, status, content_hash, embedding_model, embedding_provider, embedding_endpoint, total_chunks, updated_at)
        VALUES (${`src_${agentId}`}, ${workspaceId}, ${agentId}, 'text', 'kb.txt', 'ready', ${`hash_${agentId}`}, ${OFFLINE_EMBEDDING_MODEL}, 'offline', NULL, ${contents.length}, now())`);
      for (const content of contents) {
        await insertChunk(workspaceId, agentId, content);
      }
    }
    // #623: this source was embedded with chunk context (title + heading).
    await isolated.execute(
      sql`UPDATE data_source SET metadata = ${JSON.stringify({ chunkContext: true })}::jsonb WHERE id = 'src_agt_a2'`,
    );
    // Not read yet: it moves to the new model too.
    await isolated.execute(sql`
      INSERT INTO data_source (id, workspace_id, agent_id, type, name, status, content_hash, updated_at)
      VALUES ('src_pending', 'org_a', 'agt_a2', 'text', 'later.txt', 'pending', 'hash_pending', now())`);
  }, 60_000);

  afterAll(async () => {
    await isolated?.$client.end({ timeout: 5 });
    await db.execute(
      sql.raw(
        `DROP TABLE IF EXISTS ${TABLES.map((t) => `${SCHEMA}.${t}`).join(", ")}`,
      ),
    );
    await db.execute(sql.raw(`DROP SCHEMA IF EXISTS ${SCHEMA}`));
  });

  it("plans only sizes HNSW can index, from the configured provider", () => {
    expect(
      planDimensionMigration({ model: TARGET_MODEL, dimensions: 1024 }, openai),
    ).toEqual({
      embeddingModel: TARGET_MODEL,
      embeddingDimensions: 1024,
      embeddingProvider: "openai",
      embeddingEndpoint: "api.openai.com",
    });
    expect(() =>
      planDimensionMigration({ model: TARGET_MODEL, dimensions: 3072 }, openai),
    ).toThrow(
      expect.objectContaining({
        code: "knowledge.embedding_dimension_mismatch",
      }),
    );
    // Offline vectors are lexical: never labelled with a live model.
    expect(() =>
      planDimensionMigration(
        { model: TARGET_MODEL, dimensions: 1024 },
        resolveAiConfig({}),
      ),
    ).toThrow(
      expect.objectContaining({
        code: "knowledge.unsupported_embedding_model",
      }),
    );
  });

  it("re-embeds, indexes and swaps every vector to the new size", async () => {
    const plan = planDimensionMigration(
      { model: TARGET_MODEL, dimensions: 1024 },
      openai,
    );
    const target = createTargetEmbedder(1024);
    const embeddedTexts: string[] = [];
    const embedder: typeof target = {
      getDimensions: () => target.getDimensions(),
      generateEmbeddings: (input) => {
        embeddedTexts.push(...input.texts);
        return target.generateEmbeddings(input);
      },
    };

    expect(await dimensionMigrationStatus(isolated)).toMatchObject({
      liveDimensions: 1536,
      plan: null,
      totalChunks: 6,
      remainingChunks: null,
      index: "missing",
    });

    await prepareDimensionMigration(plan, isolated);
    await prepareDimensionMigration(plan, isolated); // again: no-op
    await expect(
      prepareDimensionMigration(
        { ...plan, embeddingDimensions: 512 },
        isolated,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(await columnType("document_chunk", "embedding_next")).toEqual({
      type: "vector(1024)",
      notnull: false,
    });

    // org_b reached its spend cap: its agent waits for the next run.
    const batches: string[] = [];
    const first = await backfillDimensionMigration({
      executor: isolated,
      embedder,
      batchSize: 2,
      beforeBatch: async ({ workspaceId, agentId }) => {
        batches.push(agentId);
        if (workspaceId === "org_b") throw spendCapReached();
      },
    });
    expect(first).toMatchObject({
      embeddedChunks: 4,
      remainingChunks: 2,
      skippedAgents: [{ workspaceId: "org_b", agentId: "agt_b1" }],
      budgetReached: false,
    });
    expect(batches).toEqual(["agt_a1", "agt_a1", "agt_a2", "agt_b1"]);
    // #623: a source marked with chunk context keeps it (title "kb");
    // unmarked sources are embedded as bare content.
    expect(embeddedTexts).toContain("kb\n\nopening hours ramadan");
    expect(embeddedTexts).toContain("refund policy annual");
    // Spend is recorded per agent batch, in the workspace that owns it.
    const events = await costEvents();
    expect(events.map((e) => [e.workspace_id, e.agent_id, e.model])).toEqual([
      ["org_a", "agt_a1", TARGET_MODEL],
      ["org_a", "agt_a1", TARGET_MODEL],
      ["org_a", "agt_a2", TARGET_MODEL],
    ]);
    // Batches are charged the agent's combined price so far minus what was
    // recorded (rounded up once), so a small batch may add nothing.
    expect(first.costUsd).toBeGreaterThan(0);
    expect(first.costUsd).toBeCloseTo(
      events.reduce((sum, e) => sum + e.usd, 0),
      6,
    );

    await expect(swapDimensionMigration(isolated)).rejects.toThrow(
      /run the backfill again/,
    );

    const second = await backfillDimensionMigration({
      executor: isolated,
      embedder,
      beforeBatch: async () => {},
    });
    expect(second).toMatchObject({ embeddedChunks: 2, remainingChunks: 0 });

    // A chunk saved after the backfill holds only an old vector.
    await insertChunk("org_b", "agt_b1", "late answer about delivery fees");
    await expect(swapDimensionMigration(isolated)).rejects.toThrow(
      /^1 chunks have no new vector yet/,
    );
    await backfillDimensionMigration({
      executor: isolated,
      embedder,
      beforeBatch: async () => {},
    });

    await expect(swapDimensionMigration(isolated)).rejects.toThrow(
      /HNSW index/,
    );
    await buildDimensionMigrationIndex(isolated);
    expect((await dimensionMigrationStatus(isolated)).index).toBe("ready");

    // A worker reading a source would save an old-size vector after the swap.
    await isolated.execute(sql`
      INSERT INTO ingestion_job (id, workspace_id, source_id, idempotency_key, status)
      VALUES ('job_reading', 'org_a', 'src_agt_a1', 'reading', 'processing')`);
    await expect(swapDimensionMigration(isolated)).rejects.toThrow(
      /stop the worker/,
    );
    await isolated.execute(sql`DELETE FROM ingestion_job`);

    await expect(swapDimensionMigration(isolated)).resolves.toMatchObject({
      swappedChunks: 7,
      relabelledSources: 4,
    });

    expect(await columnType("document_chunk", "embedding")).toEqual({
      type: "vector(1024)",
      notnull: true,
    });
    expect(
      await columnType("document_chunk", "embedding_next"),
    ).toBeUndefined();
    expect(
      await columnType("embedding_migration_stage", "embedding"),
    ).toMatchObject({ type: "vector(1024)" });
    const indexes = z
      .array(z.object({ indexname: z.string(), indexdef: z.string() }))
      .parse(
        await isolated.execute(sql`
          SELECT indexname, indexdef FROM pg_indexes
          WHERE schemaname = ${SCHEMA} AND tablename = 'document_chunk'`),
      );
    expect(indexes).toEqual([
      {
        indexname: "document_chunk_embedding_hnsw_idx",
        indexdef: expect.stringContaining(
          "USING hnsw (embedding vector_cosine_ops)",
        ),
      },
    ]);

    const sources = z
      .array(
        z.object({
          embedding_model: z.string(),
          embedding_dimensions: z.number(),
          embedding_provider: z.string().nullable(),
          embedding_endpoint: z.string().nullable(),
        }),
      )
      .parse(
        await isolated.execute(
          sql`SELECT DISTINCT embedding_model, embedding_dimensions, embedding_provider, embedding_endpoint FROM data_source`,
        ),
      );
    expect(sources).toEqual([
      {
        embedding_model: TARGET_MODEL,
        embedding_dimensions: 1024,
        embedding_provider: "openai",
        embedding_endpoint: "api.openai.com",
      },
    ]);
    // Sources the old release adds before the new one starts get the new size.
    await isolated.execute(sql`
      INSERT INTO data_source (id, workspace_id, agent_id, type, name, content_hash, updated_at)
      VALUES ('src_window', 'org_a', 'agt_a1', 'text', 'window.txt', 'hash_window', now())`);
    const [added] = z
      .array(z.object({ dims: z.number() }))
      .parse(
        await isolated.execute(
          sql`SELECT embedding_dimensions AS dims FROM data_source WHERE id = 'src_window'`,
        ),
      );
    expect(added?.dims).toBe(1024);

    // The new vectors answer queries at the new size.
    const query = await embedder.generateEmbeddings({
      workspaceId: "org_a",
      texts: ["warranty screen repair"],
      dimensions: 1024,
    });
    const [nearest] = z.array(z.object({ id: z.string() })).parse(
      await isolated.execute(sql`
          SELECT id FROM document_chunk
          ORDER BY embedding <=> ${`[${query.embeddings[0]?.embedding.join(",")}]`}::vector
          LIMIT 1`),
    );
    expect(nearest?.id).toBe(chunkIds.get("warranty screen repair"));

    // The shared tables were never touched.
    const [shared] = z.array(z.object({ type: z.string() })).parse(
      await db.execute(sql`
          SELECT format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a
          WHERE a.attrelid = 'public.document_chunk'::regclass AND a.attname = 'embedding'`),
    );
    expect(shared?.type).toBe("vector(1536)");
  }, 60_000);

  it("stops at the spend budget and can be aborted", async () => {
    const plan = planDimensionMigration(
      { model: TARGET_MODEL, dimensions: 512 },
      openai,
    );
    await prepareDimensionMigration(plan, isolated);

    const run = await backfillDimensionMigration({
      executor: isolated,
      embedder: createTargetEmbedder(512),
      batchSize: 1,
      maxUsd: 0.000001,
      beforeBatch: async () => {},
    });
    expect(run).toMatchObject({ embeddedChunks: 1, budgetReached: true });
    expect(run.remainingChunks).toBeGreaterThan(0);

    // The wrong size never reaches the column.
    await expect(
      backfillDimensionMigration({
        executor: isolated,
        embedder: createTargetEmbedder(1024),
        beforeBatch: async () => {},
      }),
    ).rejects.toMatchObject({ code: "knowledge.embedding_dimension_mismatch" });

    await expect(abortDimensionMigration(isolated)).resolves.toBe(true);
    await expect(abortDimensionMigration(isolated)).resolves.toBe(false);
    expect(await dimensionMigrationStatus(isolated)).toMatchObject({
      liveDimensions: 1024,
      plan: null,
      index: "missing",
    });
  }, 60_000);
});
