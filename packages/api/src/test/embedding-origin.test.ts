import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { eq, inArray } from "@workspace/db";
import {
  agent,
  dataSource,
  documentChunk,
  ingestionJob,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";
import { generateId } from "@workspace/shared/utils";

import {
  configuredEmbeddingOrigin,
  embeddingEndpointHost,
  OFFLINE_EMBEDDING_MODEL,
  resolveAiConfig,
} from "../modules/ai/provider";
import { runArabicDialectBenchmark } from "../modules/evaluations/benchmark-runner";
import { migrateAgentEmbeddings } from "../modules/knowledge/embedding-migration";
import { processSourceIngestion } from "../modules/knowledge/indexer";
import {
  assertSourcesQueryable,
  retrieveWorkspaceChunks,
} from "../modules/retrieval/retrieval-service";

/**
 * Issue #199: vectors carry where they were embedded (provider and API
 * host), not only the model name. The same model name served by another
 * endpoint (another Ollama box, a gateway) is another embedding space.
 */

const TEXT = "Returns are accepted within 14 days with the receipt.";
/** Another server: same model label, different embedding space. */
const FOREIGN_ORIGIN = {
  embeddingProvider: "openai",
  embeddingEndpoint: "gpu-box.internal:8000",
} as const;

async function origin(sourceId: string) {
  const [row] = await db
    .select({
      embeddingModel: dataSource.embeddingModel,
      embeddingProvider: dataSource.embeddingProvider,
      embeddingEndpoint: dataSource.embeddingEndpoint,
    })
    .from(dataSource)
    .where(eq(dataSource.id, sourceId));
  return row;
}

/** Pretends the source's vectors came from another endpoint. */
async function relabel(sourceId: string) {
  await db
    .update(dataSource)
    .set(FOREIGN_ORIGIN)
    .where(eq(dataSource.id, sourceId));
}

describe("embedding origin", () => {
  it("records the API host, never credentials, path or query", () => {
    expect(
      embeddingEndpointHost("https://user:secret@API.OpenAI.com/v1/?k=1"),
    ).toBe("api.openai.com");
    expect(embeddingEndpointHost("http://localhost:11434/v1")).toBe(
      "localhost:11434",
    );

    expect(configuredEmbeddingOrigin(resolveAiConfig({}))).toEqual({
      embeddingProvider: "offline",
      embeddingEndpoint: null,
    });
    expect(
      configuredEmbeddingOrigin(resolveAiConfig({ OPENAI_API_KEY: "k" })),
    ).toEqual({
      embeddingProvider: "openai",
      embeddingEndpoint: "api.openai.com",
    });
    expect(
      configuredEmbeddingOrigin(
        resolveAiConfig({
          OPENAI_API_KEY: "k",
          AI_BASE_URL: "http://localhost:11434/v1",
        }),
      ),
    ).toEqual({
      embeddingProvider: "openai",
      embeddingEndpoint: "localhost:11434",
    });
  });

  it("retrieval refuses vectors from another endpoint or an unknown origin", () => {
    const expected = {
      embeddingModel: "local-1536",
      embeddingProvider: "openai",
      embeddingEndpoint: "localhost:11434",
    };
    expect(() => assertSourcesQueryable([expected], expected)).not.toThrow();
    expect(() => assertSourcesQueryable([], expected)).not.toThrow();

    const refused = expect.objectContaining({
      status: 409,
      code: "knowledge.embedding_provenance_mismatch",
    });
    expect(() =>
      assertSourcesQueryable(
        [expected, { ...expected, ...FOREIGN_ORIGIN }],
        expected,
      ),
    ).toThrow(refused);
    // Written before origins were recorded, from an endpoint nobody knows.
    expect(() =>
      assertSourcesQueryable(
        [{ ...expected, embeddingProvider: null, embeddingEndpoint: null }],
        expected,
      ),
    ).toThrow(refused);
    expect(() =>
      assertSourcesQueryable(
        [{ ...expected, embeddingModel: "text-embedding-3-small" }],
        expected,
      ),
    ).toThrow(refused);
  });

  it("keeps the provider and host out of the refusal and logs them on the server", () => {
    // The refusal reaches anonymous widget visitors through onError.
    const query = {
      embeddingModel: "local-1536",
      embeddingProvider: "openai",
      embeddingEndpoint: "10.0.0.12:11434",
    };
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    let message = "";
    try {
      assertSourcesQueryable(
        [
          { ...query, ...FOREIGN_ORIGIN },
          { ...query, embeddingProvider: null, embeddingEndpoint: null },
        ],
        query,
        { workspaceId: "org_leak", agentId: "agt_leak" },
      );
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe(
      "Knowledge was embedded with local-1536 (another origin), local-1536 (unknown origin), but queries are embedded with local-1536; re-index or migrate the agent's sources",
    );
    expect(message).not.toMatch(/10\.0\.0\.12|11434|gpu-box|openai/);
    expect(warn).toHaveBeenCalledWith(
      {
        workspaceId: "org_leak",
        agentId: "agt_leak",
        sources: [
          "local-1536 via openai at gpu-box.internal:8000",
          "local-1536 (unknown endpoint)",
        ],
        query: "local-1536 via openai at 10.0.0.12:11434",
      },
      expect.any(String),
    );
    warn.mockRestore();
  });
});

describe("stored embedding origin (database)", () => {
  const createdOrgIds: string[] = [];
  let orgId = "";
  let agentId = "";

  beforeAll(async () => {
    const runId = generateId();
    orgId = `org_emb_origin_${runId}`;
    agentId = `agt_emb_origin_${runId}`;
    await db.insert(organization).values({
      id: orgId,
      name: `Embedding origin ${runId}`,
      slug: `emb-origin-${runId.toLowerCase()}`,
      createdAt: new Date(),
    });
    createdOrgIds.push(orgId);
    await db.insert(agent).values({
      id: agentId,
      workspaceId: orgId,
      name: "Embedding origin",
      slug: "embedding-origin",
      status: "active",
    });
  }, 60_000);

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db
        .delete(organization)
        .where(inArray(organization.id, createdOrgIds));
    }
  });

  async function createSource(label: string): Promise<string> {
    const id = `src_${label}_${generateId()}`;
    await db.insert(dataSource).values({
      id,
      workspaceId: orgId,
      agentId,
      type: "text",
      name: `${label}.txt`,
      status: "pending",
      contentHash: `pending_${id}`,
    });
    return id;
  }

  function ingest(sourceId: string, text = TEXT) {
    const fileBuffer = Buffer.from(text, "utf8");
    return processSourceIngestion({
      workspaceId: orgId,
      sourceId,
      fileBuffer,
      overrideMeta: {
        name: "policy.txt",
        type: "text",
        contentType: "text/plain",
        sizeBytes: fileBuffer.byteLength,
      },
    });
  }

  it("stamps the configured origin on newly embedded vectors", async () => {
    const sourceId = await createSource("stamp");
    await expect(ingest(sourceId)).resolves.toMatchObject({
      status: "ready",
      deduplicated: false,
    });
    expect(await origin(sourceId)).toEqual({
      embeddingModel: OFFLINE_EMBEDDING_MODEL,
      ...configuredEmbeddingOrigin(),
    });
  });

  it("re-embeds unchanged text whose vectors came from another endpoint", async () => {
    // Unique text: no other source of the agent could lend its vectors.
    const text = `${TEXT} Unchanged ${generateId()}.`;
    const sourceId = await createSource("unchanged");
    await ingest(sourceId, text);
    await relabel(sourceId);

    await expect(ingest(sourceId, text)).resolves.toMatchObject({
      status: "ready",
      deduplicated: false,
    });
    expect(await origin(sourceId)).toMatchObject(configuredEmbeddingOrigin());
  });

  it("never copies a duplicate's vectors from another endpoint", async () => {
    const text = `${TEXT} Duplicate ${generateId()}.`;
    const first = await createSource("dup_a");
    await ingest(first, text);
    await relabel(first);

    const second = await createSource("dup_b");
    await expect(ingest(second, text)).resolves.toMatchObject({
      status: "ready",
      deduplicated: false,
    });
    expect(await origin(second)).toMatchObject(configuredEmbeddingOrigin());
  });

  it("refuses to query an agent whose vectors came from another endpoint", async () => {
    const runId = generateId();
    const otherAgent = `agt_emb_origin_q_${runId}`;
    await db.insert(agent).values({
      id: otherAgent,
      workspaceId: orgId,
      name: "Embedding origin query",
      slug: `embedding-origin-q-${runId.toLowerCase()}`,
      status: "active",
    });
    await db.insert(dataSource).values({
      id: `src_q_${runId}`,
      workspaceId: orgId,
      agentId: otherAgent,
      type: "text",
      name: "foreign.txt",
      status: "ready",
      contentHash: `foreign_${runId}`,
      embeddingModel: OFFLINE_EMBEDDING_MODEL,
      ...FOREIGN_ORIGIN,
      totalChunks: 1,
    });

    await expect(
      retrieveWorkspaceChunks({
        workspaceId: orgId,
        agentId: otherAgent,
        query: "returns",
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "knowledge.embedding_provenance_mismatch",
    });
  });

  it("an embedding migration re-embeds and stamps the configured origin", async () => {
    const runId = generateId();
    const migrated = `agt_emb_origin_m_${runId}`;
    await db.insert(agent).values({
      id: migrated,
      workspaceId: orgId,
      name: "Embedding origin migration",
      slug: `embedding-origin-m-${runId.toLowerCase()}`,
      status: "active",
    });
    const sourceId = `src_m_${runId}`;
    await db.insert(dataSource).values({
      id: sourceId,
      workspaceId: orgId,
      agentId: migrated,
      type: "text",
      name: "foreign.txt",
      status: "ready",
      contentHash: `migrate_${runId}`,
      embeddingModel: OFFLINE_EMBEDDING_MODEL,
      ...FOREIGN_ORIGIN,
      totalChunks: 1,
    });
    await db.insert(documentChunk).values({
      sourceId,
      workspaceId: orgId,
      agentId: migrated,
      chunkIndex: 0,
      content: TEXT,
      tokenCount: 12,
      embedding: Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0)),
    });
    const [job] = await db
      .insert(ingestionJob)
      .values({
        workspaceId: orgId,
        agentId: migrated,
        type: "migrate",
        idempotencyKey: `migrate:${migrated}`,
        status: "processing",
      })
      .returning({ id: ingestionJob.id });

    await expect(
      migrateAgentEmbeddings({
        jobId: job?.id ?? "",
        workspaceId: orgId,
        agentId: migrated,
        targetModel: OFFLINE_EMBEDDING_MODEL,
        targetDimensions: 1536,
      }),
    ).resolves.toMatchObject({ migratedChunks: 1 });
    expect(await origin(sourceId)).toEqual({
      embeddingModel: OFFLINE_EMBEDDING_MODEL,
      ...configuredEmbeddingOrigin(),
    });
  });

  it("the Arabic dialect benchmark stamps the configured origin, so retrieval answers", async () => {
    // eval:ar seeds a ready source itself; without an origin every question
    // is refused with 409 (the golden set is covered in phase-3-slice-1).
    const report = await runArabicDialectBenchmark();
    expect(report.cases.length).toBeGreaterThan(0);
    expect(report.generationMode).toBe("deterministic");
    // The clarify set (issue #622) runs in the same workspace.
    expect(report.clarify.cases.length).toBeGreaterThanOrEqual(30);
    expect(report.clarify.byDialectGroup.map((g) => g.slice)).toEqual([
      "msa",
      "dialect",
      "arabizi",
    ]);
  }, 120_000);
});
