import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { inArray, sql } from "@workspace/db";
import {
  agent,
  dataSource,
  documentChunk,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { createDeterministicEmbeddingProvider } from "../modules/knowledge/embeddings";
import { createPgVectorStore } from "../modules/knowledge/vector-store";

/**
 * #763: the dense leg must not depend on other tenants' rows. A tenant with
 * a few more chunks than the dense candidate limit got its candidates from
 * the shared HNSW graph, which returned a full but approximate page whose
 * contents changed with whatever else was in the index, so the Arabic
 * retrieval eval flaked in CI. Small tenants are ranked exactly.
 */

const FIXTURE = resolve(
  import.meta.dirname,
  "../../../../docs/fixtures/golden-set-ar-v1.json",
);
const NOISE_CHUNKS = 2000;

const fixtureSchema = z.object({
  chunks: z.array(z.object({ id: z.string(), content: z.string() })),
  cases: z.array(
    z.object({
      id: z.string(),
      question: z.string(),
      expected: z.array(z.string()),
    }),
  ),
});

const embedder = createDeterministicEmbeddingProvider();
const createdOrgIds: string[] = [];

// Deterministic PRNG so the neighbour's rows are identical on every run.
function prng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

async function seedTenant(label: string, texts: string[]) {
  const runId = generateId();
  const orgId = `org_${label}_${runId}`;
  const agentId = `agt_${label}_${runId}`;
  const sourceId = `src_${label}_${runId}`;
  await db.insert(organization).values({
    id: orgId,
    name: `Dense determinism ${label} ${runId}`,
    slug: `dense-determinism-${label}-${runId.toLowerCase()}`,
    createdAt: new Date(),
  });
  createdOrgIds.push(orgId);
  await db.insert(agent).values({
    id: agentId,
    workspaceId: orgId,
    name: label,
    slug: label,
    status: "active",
  });
  const embedded = await embedder.generateEmbeddings({
    workspaceId: orgId,
    texts,
  });
  await db.insert(dataSource).values({
    id: sourceId,
    workspaceId: orgId,
    agentId,
    type: "text",
    name: `${label}.md`,
    status: "ready",
    contentHash: `dense_${runId}`,
    embeddingModel: embedded.model,
    totalChunks: texts.length,
  });
  for (let i = 0; i < texts.length; i += 250) {
    await db.insert(documentChunk).values(
      texts.slice(i, i + 250).map((content, j) => ({
        id: `${runId}_${String(i + j).padStart(5, "0")}`,
        sourceId,
        workspaceId: orgId,
        agentId,
        chunkIndex: i + j,
        content,
        tokenCount: 10,
        embedding: embedded.embeddings[i + j]?.embedding ?? [],
      })),
    );
  }
  return { orgId, agentId };
}

describe("dense leg ranks a small tenant exactly next to a big neighbour", () => {
  const fixture = fixtureSchema.parse(
    JSON.parse(readFileSync(FIXTURE, "utf8")),
  );
  let tenant: Awaited<ReturnType<typeof seedTenant>>;

  beforeAll(async () => {
    // Neighbour: rows made of the fixture's own words, so they sit in the
    // same region of the graph as the tenant's chunks.
    const words = [
      ...fixture.chunks.map((c) => c.content),
      ...fixture.cases.map((c) => c.question),
    ]
      .join(" ")
      .split(/\s+/);
    const rand = prng(763);
    await seedTenant(
      "neighbour",
      Array.from({ length: NOISE_CHUNKS }, () =>
        Array.from(
          { length: 12 },
          () => words[Math.floor(rand() * words.length)],
        ).join(" "),
      ),
    );
    tenant = await seedTenant(
      "tenant",
      fixture.chunks.map((c) => c.content),
    );
    await db.execute(sql`ANALYZE document_chunk`);
  }, 120_000);

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db
        .delete(organization)
        .where(inArray(organization.id, createdOrgIds));
    }
  }, 60_000);

  it("returns the exact dense top-k for every question", async () => {
    const store = createPgVectorStore();
    const mismatches: string[] = [];
    for (const tc of fixture.cases) {
      const [query] = (
        await embedder.generateEmbeddings({
          workspaceId: tenant.orgId,
          texts: [tc.question],
        })
      ).embeddings;
      const vector = query?.embedding ?? [];
      const exact = await db.execute(sql`
        SELECT dc.id FROM document_chunk dc
        WHERE dc.workspace_id = ${tenant.orgId} AND dc.agent_id = ${tenant.agentId}
          AND 1 - (dc.embedding <=> ${`[${vector.join(",")}]`}::vector) >= 0
        ORDER BY (dc.embedding <=> ${`[${vector.join(",")}]`}::vector) + 0, dc.id
        LIMIT 5
      `);
      const results = await store.search({
        workspaceId: tenant.orgId,
        agentId: tenant.agentId,
        denseVector: vector,
        limit: 5,
        scoreThreshold: 0,
      });
      const want = exact.map((r) => String(r.id)).join();
      const got = results.map((r) => r.chunkId).join();
      if (want !== got) mismatches.push(tc.id);
    }
    expect(mismatches).toEqual([]);
  }, 120_000);
});
