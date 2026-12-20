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

function fakeDeps(embedded: string[]): IndexerDependencies {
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
          contentHash: `chunkctx_${generateId()}`,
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

async function indexOne(embedded: string[]) {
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
  const result = await claimAndProcessNextJob(fakeDeps(embedded), {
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
});
