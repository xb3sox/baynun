import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { inArray } from "@workspace/db";
import {
  agent,
  dataSource,
  documentChunk,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { estimateTokens } from "../modules/knowledge/chunker";
import { createDeterministicEmbeddingProvider } from "../modules/knowledge/embeddings";
import { createPgVectorStore } from "../modules/knowledge/vector-store";
import { retrieveWorkspaceChunks } from "../modules/retrieval/retrieval-service";

/**
 * Issue #43: vectors from two embedding models live in different spaces. A
 * source indexed with another model must never be ranked against the query
 * vector, in the dense leg or the keyword leg, so the SQL filters by
 * data_source.embedding_model.
 */

const embedder = createDeterministicEmbeddingProvider();
const QUERY_MODEL = "deterministic-test-1536";
const FOREIGN_MODEL = "foreign-embedding-model";
const CONTENT = "Refunds for annual plans are issued within 30 days.";

const createdOrgIds: string[] = [];
let orgId = "";
let agentId = "";
let ownChunkId = "";
let foreignChunkId = "";

async function seedSource(model: string, label: string): Promise<string> {
  const sourceId = `src_${label}_${generateId()}`;
  const chunkId = `chk_${label}_${generateId()}`;
  const embedded = await embedder.generateEmbeddings({
    workspaceId: orgId,
    texts: [CONTENT],
  });
  await db.insert(dataSource).values({
    id: sourceId,
    workspaceId: orgId,
    agentId,
    type: "text",
    name: `${label}.md`,
    status: "ready",
    contentHash: `model_filter_${sourceId}`,
    embeddingModel: model,
    totalChunks: 1,
  });
  await db.insert(documentChunk).values({
    id: chunkId,
    sourceId,
    workspaceId: orgId,
    agentId,
    chunkIndex: 0,
    content: CONTENT,
    tokenCount: estimateTokens(CONTENT),
    // Same vector on purpose: only the model label tells them apart.
    embedding: embedded.embeddings[0]?.embedding ?? [],
  });
  return chunkId;
}

describe("retrieval filters by embedding_model in SQL", () => {
  beforeAll(async () => {
    const runId = generateId();
    orgId = `org_model_filter_${runId}`;
    agentId = `agt_model_filter_${runId}`;
    await db.insert(organization).values({
      id: orgId,
      name: `Model filter ${runId}`,
      slug: `model-filter-${runId.toLowerCase()}`,
      createdAt: new Date(),
    });
    createdOrgIds.push(orgId);
    await db.insert(agent).values({
      id: agentId,
      workspaceId: orgId,
      name: "Model filter",
      slug: "model-filter",
      status: "active",
    });
    ownChunkId = await seedSource(QUERY_MODEL, "own");
    foreignChunkId = await seedSource(FOREIGN_MODEL, "foreign");
  }, 60_000);

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db
        .delete(organization)
        .where(inArray(organization.id, createdOrgIds));
    }
  });

  async function queryVector(): Promise<number[]> {
    const out = await embedder.generateEmbeddings({
      workspaceId: orgId,
      texts: ["annual plan refunds"],
    });
    return out.embeddings[0]?.embedding ?? [];
  }

  it("vector store drops chunks from another model in both legs", async () => {
    const store = createPgVectorStore();
    const denseVector = await queryVector();
    const base = { workspaceId: orgId, agentId, denseVector, limit: 5 };

    const unfiltered = await store.search({ ...base, scoreThreshold: 0.1 });
    expect(new Set(unfiltered.map((r) => r.chunkId))).toEqual(
      new Set([ownChunkId, foreignChunkId]),
    );

    const dense = await store.search({
      ...base,
      scoreThreshold: 0.1,
      embeddingModel: QUERY_MODEL,
    });
    expect(dense.map((r) => r.chunkId)).toEqual([ownChunkId]);

    // The foreign chunk matches the keywords too and must still be dropped.
    const hybrid = await store.search({
      ...base,
      queryText: "annual plan refunds",
      scoreThreshold: 0.1,
      embeddingModel: QUERY_MODEL,
    });
    expect(hybrid.map((r) => r.chunkId)).toEqual([ownChunkId]);
  });

  it("retrieveWorkspaceChunks passes the query's embedding model", async () => {
    const result = await retrieveWorkspaceChunks(
      { workspaceId: orgId, agentId, query: "annual plan refunds" },
      { embedder },
    );
    expect(result.chunks.map((c) => c.chunkId)).toEqual([ownChunkId]);
  });
});
