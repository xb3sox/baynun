import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { asc, eq, inArray } from "@workspace/db";
import {
  agent,
  dataSource,
  documentChunk,
  ingestionJob,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import {
  configuredEmbeddingOrigin,
  OFFLINE_EMBEDDING_MODEL,
} from "../modules/ai/provider";
import { migrateAgentEmbeddings } from "../modules/knowledge/embedding-migration";
import { claimAndProcessNextJob } from "../modules/knowledge/indexer";

import type { IndexerDependencies } from "../modules/knowledge/indexer";

/**
 * Chunk-context experiment (#623): with the flag on, the indexer embeds each
 * chunk with its document title and section heading in front; the stored
 * chunk keeps its own content. Fake parser and embedder, no provider call.
 */
const DIMS = 1536;
const runId = generateId();
const orgId = `org_chunkctx_${runId}`;
const agentId = `agt_chunkctx_${runId}`;

const CHUNKS = [
  { content: "نستقبل المراجعين من 9 صباحاً", heading: "أوقات العمل" },
  { content: "تنظيف الأسنان 200 ريال", heading: "الأسعار" },
];

function fakeDeps(
  embedded: string[],
  contentHash = `chunkctx_${generateId()}`,
): IndexerDependencies {
  return {
    parser: {
      supportsContentType: () => true,
      parse: () =>
        Promise.resolve({
          text: CHUNKS.map((c) => c.content).join("\n"),
          chunks: CHUNKS.map((c, idx) => ({
            ...c,
            pageNumber: idx + 1,
            metadata: {},
          })),
          totalPages: CHUNKS.length,
          extractedTablesCount: 0,
          contentHash,
          executionDurationMs: 1,
        }),
    },
    embedder: {
      getDimensions: () => DIMS,
      generateEmbeddings: ({ texts }) => {
        embedded.push(...texts);
        return Promise.resolve({
          embeddings: texts.map(() => ({
            embedding: Array.from({ length: DIMS }, () => 1 / Math.sqrt(DIMS)),
            tokenCount: 1,
          })),
          model: "test-embedding",
          totalTokens: texts.length,
        });
      },
    },
  };
}

async function indexOne(embedded: string[], contentHash?: string) {
  const sourceId = generateId();
  await db.insert(dataSource).values({
    id: sourceId,
    workspaceId: orgId,
    agentId,
    type: "file",
    name: "clinic-faq.pdf",
    status: "pending",
    storagePath: `${orgId}/knowledge/clinic-faq.pdf`,
    contentHash: `pending_${sourceId}`,
    metadata: { contentType: "application/pdf", sizeBytes: 1 },
  });
  await db
    .insert(ingestionJob)
    .values({ workspaceId: orgId, sourceId, idempotencyKey: sourceId });
  const result = await claimAndProcessNextJob(fakeDeps(embedded, contentHash), {
    workspaceId: orgId,
  });
  expect(result?.status).toBe("ready");
  return db
    .select({ content: documentChunk.content, heading: documentChunk.heading })
    .from(documentChunk)
    .where(eq(documentChunk.sourceId, sourceId))
    .orderBy(asc(documentChunk.chunkIndex));
}

describe("chunk-context experiment in the indexer (#623)", () => {
  beforeAll(async () => {
    await db.insert(organization).values({
      id: orgId,
      name: `Chunk context ${runId}`,
      slug: `chunk-ctx-${runId.toLowerCase()}`,
      createdAt: new Date(),
    });
    await db.insert(agent).values({
      id: agentId,
      workspaceId: orgId,
      name: "chunk ctx",
      slug: "chunk-ctx",
      status: "draft",
    });
  }, 30_000);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await db.delete(organization).where(inArray(organization.id, [orgId]));
  });

  it("embeds the bare content by default", async () => {
    vi.stubEnv("KNOWLEDGE_CHUNK_CONTEXT", "");
    const embedded: string[] = [];
    await indexOne(embedded);
    expect(embedded).toEqual(CHUNKS.map((c) => c.content));
  });

  it("embeds title + heading when on, and stores the content unchanged", async () => {
    vi.stubEnv("KNOWLEDGE_CHUNK_CONTEXT", "true");
    const embedded: string[] = [];
    const stored = await indexOne(embedded);
    expect(embedded).toEqual(
      CHUNKS.map((c) => `clinic-faq\n${c.heading}\n\n${c.content}`),
    );
    expect(stored).toEqual(CHUNKS);
  });

  it("never reuses vectors embedded in the other mode", async () => {
    const hash = `chunkctx_same_${generateId()}`;
    vi.stubEnv("KNOWLEDGE_CHUNK_CONTEXT", "");
    await indexOne([], hash);
    // Same text, flag now on: embedded again with context, not cloned.
    vi.stubEnv("KNOWLEDGE_CHUNK_CONTEXT", "true");
    const withContext: string[] = [];
    await indexOne(withContext, hash);
    expect(withContext).toHaveLength(CHUNKS.length);
    expect(withContext[0]).toContain("clinic-faq\n");
    const [marked] = await db
      .select({ metadata: dataSource.metadata })
      .from(dataSource)
      .where(eq(dataSource.contentHash, hash))
      .orderBy(asc(dataSource.createdAt))
      .offset(1);
    expect(marked?.metadata).toMatchObject({ chunkContext: true });
  });

  it("an embedding migration keeps each source's chunk-context mode", async () => {
    // Codex review on #925: migration re-embedded bare content for a
    // source marked as embedded with context.
    const migrated = `agt_chunkctx_m_${generateId()}`;
    await db.insert(agent).values({
      id: migrated,
      workspaceId: orgId,
      name: "chunk ctx migration",
      slug: `chunk-ctx-m-${generateId().toLowerCase()}`,
      status: "active",
    });
    const rows = [
      { name: "clinic-faq.pdf", marked: true },
      { name: "store.txt", marked: false },
    ].map((s) => ({ ...s, id: `src_chunkctx_m_${generateId()}` }));
    for (const [idx, row] of rows.entries()) {
      await db.insert(dataSource).values({
        id: row.id,
        workspaceId: orgId,
        agentId: migrated,
        type: "text",
        name: row.name,
        status: "ready",
        contentHash: `chunkctx_m_${row.id}`,
        embeddingModel: OFFLINE_EMBEDDING_MODEL,
        ...configuredEmbeddingOrigin(),
        metadata: row.marked ? { chunkContext: true } : {},
        totalChunks: 1,
      });
      await db.insert(documentChunk).values({
        sourceId: row.id,
        workspaceId: orgId,
        agentId: migrated,
        chunkIndex: 0,
        content: CHUNKS[idx]?.content ?? "",
        heading: CHUNKS[idx]?.heading,
        tokenCount: 4,
        embedding: Array.from({ length: DIMS }, (_, i) => (i === 0 ? 1 : 0)),
      });
    }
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

    const embedded: string[] = [];
    await migrateAgentEmbeddings(
      {
        jobId: job?.id ?? "",
        workspaceId: orgId,
        agentId: migrated,
        targetModel: OFFLINE_EMBEDDING_MODEL,
        targetDimensions: DIMS,
      },
      {
        embedder: {
          getDimensions: () => DIMS,
          generateEmbeddings: ({ texts }) => {
            embedded.push(...texts);
            return Promise.resolve({
              embeddings: texts.map(() => ({
                embedding: Array.from({ length: DIMS }, (_, i) =>
                  i === 0 ? 1 : 0,
                ),
                tokenCount: 1,
              })),
              model: OFFLINE_EMBEDDING_MODEL,
              totalTokens: texts.length,
            });
          },
        },
      },
    );
    expect(embedded).toHaveLength(2);
    expect(embedded).toEqual(
      expect.arrayContaining([
        `clinic-faq\n${CHUNKS[0]?.heading}\n\n${CHUNKS[0]?.content}`,
        CHUNKS[1]?.content,
      ]),
    );
  });
});
