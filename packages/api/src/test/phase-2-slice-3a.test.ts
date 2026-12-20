import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, count, eq, gte, inArray, sql } from "@workspace/db";
import {
  auditEvent,
  conversation,
  customer,
  dataSource,
  documentChunk,
  embeddingMigrationStage,
  ingestionJob,
  message,
  organization,
  subscription,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { appRouter } from "../index";
import {
  isPrivateOrReservedIp,
  safeHttpRequest,
} from "../modules/core/safe-http";
import { crawlWebsite } from "../modules/knowledge/crawler";
import { createDeterministicEmbeddingProvider } from "../modules/knowledge/embeddings";
import { claimAndProcessNextJob } from "../modules/knowledge/indexer";
import { createPgVectorStore } from "../modules/knowledge/vector-store";
import { retrieveWorkspaceChunks } from "../modules/retrieval/retrieval-service";
import { drainIngestionJobs } from "./knowledge-worker";

import type { SafeHttpRequestDispatchInput } from "../modules/core/safe-http";
import type { LookupAddress } from "node:dns";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const PREMIUM_MONTHLY_VARIANT = "starter-month-sar";

const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

async function signUpAndGetCookie(email: string, name: string) {
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name },
  });
  createdUserIds.push(signUp.user.id);

  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, signUp.user.id));

  const signInRes = await appRouter.request(
    `${ORIGIN}/api/auth/sign-in/email`,
    {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password: PASSWORD }),
    },
  );
  const cookie = signInRes.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

  return { userId: signUp.user.id, cookie };
}

async function resolveAllPinned(input: SafeHttpRequestDispatchInput) {
  return new Promise<LookupAddress[]>((resolve, reject) => {
    input.lookup(input.url.hostname, { all: true }, (err, addr) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(Array.isArray(addr) ? addr : []);
    });
  });
}

describe("Phase 2 Slice 3A: Safe Crawler, Embedding Migration, Worker Queue & Quotas", () => {
  let ownerCookie = "";
  let outsiderCookie = "";
  let orgId = "";
  let orgIdQuota = "";
  let primaryAgentId = "";
  let seededSourceId = "";

  beforeAll(async () => {
    const owner = await signUpAndGetCookie(
      `p2s3a-owner-${RUN_ID}@example.com`,
      "Slice3A Owner",
    );
    ownerCookie = owner.cookie;

    const outsider = await signUpAndGetCookie(
      `p2s3a-outsider-${RUN_ID}@example.com`,
      "Slice3A Outsider",
    );
    outsiderCookie = outsider.cookie;

    const org = await auth.api.createOrganization({
      body: {
        name: `Slice3A Org ${RUN_ID}`,
        slug: `p2s3a-org-${RUN_ID}`,
        userId: owner.userId,
      },
    });
    if (!org) throw new Error("Failed to create test organization");
    orgId = org.id;
    createdOrgIds.push(orgId);

    const quotaOrg = await auth.api.createOrganization({
      body: {
        name: `Slice3A Quota Org ${RUN_ID}`,
        slug: `p2s3a-quota-${RUN_ID}`,
        userId: owner.userId,
      },
    });
    if (!quotaOrg) throw new Error("Failed to create quota test organization");
    orgIdQuota = quotaOrg.id;
    createdOrgIds.push(orgIdQuota);
    // These cases test the free plan: end the new workspaces' trial (#71).
    await db
      .update(organization)
      .set({ trialEndsAt: null })
      .where(inArray(organization.id, [orgId, orgIdQuota]));

    const agentRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "Slice3A Agent One",
          slug: `s3a-agent-1-${RUN_ID}`,
        }),
      },
    );
    if (agentRes.status !== 201) {
      throw new Error(`Failed to create primary agent: ${agentRes.status}`);
    }
    const created = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await agentRes.json());
    primaryAgentId = created.agent.id;

    const inlineRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources/inline`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "migration-baseline.txt",
          type: "text",
          contentType: "text/plain",
          content:
            "Baynun Enterprise backups run hourly with zero-downtime snapshots.",
        }),
      },
    );
    if (inlineRes.status !== 202) {
      throw new Error(`Failed to queue baseline source: ${inlineRes.status}`);
    }
    const inlineBody = z
      .object({ sourceId: z.string() })
      .parse(await inlineRes.json());
    seededSourceId = inlineBody.sourceId;
    const [indexed] = await drainIngestionJobs(orgId);
    if (indexed?.status !== "ready") {
      throw new Error("Failed to index baseline source");
    }
  }, 30_000);

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db
        .delete(customer)
        .where(inArray(customer.referenceId, createdOrgIds));
      await db
        .delete(organization)
        .where(inArray(organization.id, createdOrgIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(user).where(inArray(user.id, createdUserIds));
    }
  }, 30_000);

  it("P2-03: blocks private/metadata SSRF probes, defeats DNS rebinding with socket pinning, and crawls same-domain BFS depth 2", async () => {
    let privateOrMetadataRequestCount = 0;

    expect(isPrivateOrReservedIp("0:0:0:0:0:ffff:127.0.0.1")).toBe(true);
    await expect(
      safeHttpRequest({ url: "http://127.0.0.1:1/" }),
    ).rejects.toThrow(/Private, loopback, or metadata/i);

    const ssrfProbes = [
      "http://127.0.0.1/admin",
      "http://localhost:3000/api/health",
      "http://localhost./api/health",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/",
      "http://[::ffff:169.254.169.254]/",
      "http://[::169.254.169.254]/",
      "http://[::ffff:0:169.254.169.254]/",
      "http://[64:ff9b::169.254.169.254]/",
      "http://[2002:7f00:1::]/",
      "http://10.0.0.1/",
      "http://172.16.0.1/",
      "http://192.168.1.1/",
      "http://100.64.0.1/",
      "http://2130706433/",
      "file:///etc/passwd",
    ];

    for (const target of ssrfProbes) {
      await expect(
        safeHttpRequest(
          { url: target },
          {
            resolveDns: async () => [{ address: "127.0.0.1", family: 4 }],
            requestImpl: async () => {
              privateOrMetadataRequestCount += 1;
              return {
                status: 200,
                headers: {},
                bodyBuffer: Buffer.from("ok"),
              };
            },
          },
        ),
      ).rejects.toThrow(/blocked|permitted/i);
    }
    expect(privateOrMetadataRequestCount).toBe(0);

    // Redirect from public host -> IMDS 169.254.169.254 must never transmit second hop
    let secondHopSent = false;
    await expect(
      safeHttpRequest(
        { url: "https://docs.public-example.test/start" },
        {
          resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
          requestImpl: async (req) => {
            if (req.url.hostname === "docs.public-example.test") {
              return {
                status: 302,
                headers: {
                  location: "http://169.254.169.254/latest/meta-data/",
                },
                bodyBuffer: Buffer.alloc(0),
              };
            }
            secondHopSent = true;
            return {
              status: 200,
              headers: {},
              bodyBuffer: Buffer.from("leak"),
            };
          },
        },
      ),
    ).rejects.toThrow(/Private, loopback, or metadata/i);
    expect(secondHopSent).toBe(false);

    // DNS rebinding: resolveDns returns public IP on call 1, IMDS IP on call 2; socket must stay pinned to call 1
    let dnsCalls = 0;
    let observedPinnedList: LookupAddress[] = [];
    const rebindRes = await safeHttpRequest(
      { url: "https://rebind.public-example.test/page" },
      {
        resolveDns: async () => {
          dnsCalls += 1;
          return dnsCalls === 1
            ? [{ address: "93.184.216.34", family: 4 }]
            : [{ address: "169.254.169.254", family: 4 }];
        },
        requestImpl: async (req) => {
          observedPinnedList = await resolveAllPinned(req);
          return {
            status: 200,
            headers: { "content-type": "text/plain" },
            bodyBuffer: Buffer.from("safe pinned payload"),
          };
        },
      },
    );
    expect(dnsCalls).toBe(1);
    expect(rebindRes.pinnedAddress).toBe("93.184.216.34");
    expect(observedPinnedList).toEqual([
      { address: "93.184.216.34", family: 4 },
    ]);

    // Same-domain BFS crawl depth 2 with robots.txt disallow & external link exclusion
    const fixtures: Record<
      string,
      { status: number; ct: string; body: string; location?: string }
    > = {
      "https://kb.example.org/robots.txt": {
        status: 200,
        ct: "text/plain",
        body: "User-agent: *\n# Block private\nDisallow: /private\n",
      },
      "https://kb.example.org": {
        status: 200,
        ct: "text/html",
        body: `<html><head><title>Home</title><script>evil()</script></head><body>
            <a href="/pricing">Pricing</a>
            <a href="/private/secret">Secret</a>
            <a href="/redir-priv">Redirect</a>
            <a href="https://other-domain.org/leak">External</a>
          </body></html>`,
      },
      "https://kb.example.org/redir-priv": {
        status: 302,
        ct: "text/plain",
        body: "",
        location: "https://kb.example.org/private/secret",
      },
      "https://kb.example.org/private/secret": {
        status: 200,
        ct: "text/html",
        body: "<html><body>Should never be returned</body></html>",
      },
      "https://kb.example.org/pricing": {
        status: 200,
        ct: "text/html",
        body: `<html><head><title>Pricing</title></head><body>
            <p>Starter &amp; Pro tiers available.</p>
            <a href="/sla">SLA</a>
          </body></html>`,
      },
      "https://kb.example.org/sla": {
        status: 200,
        ct: "text/html",
        body: `<html><head><title>SLA</title></head><body>
            <p>99.99% uptime SLA.</p>
            <a href="/depth3">Too deep</a>
          </body></html>`,
      },
      "https://kb.example.org/depth3": {
        status: 200,
        ct: "text/html",
        body: "<html><body>Should not crawl depth 3</body></html>",
      },
    };

    const crawlResult = await crawlWebsite(
      { seedUrl: "https://kb.example.org/", maxDepth: 2, maxPages: 10 },
      {
        resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
        requestImpl: async (req) => {
          const key = req.url.toString().replace(/\/$/, "");
          const hit = fixtures[key] ?? fixtures[req.url.toString()];
          if (!hit) {
            return { status: 404, headers: {}, bodyBuffer: Buffer.alloc(0) };
          }
          return {
            status: hit.status,
            headers: hit.location
              ? { "content-type": hit.ct, location: hit.location }
              : { "content-type": hit.ct },
            bodyBuffer: Buffer.from(hit.body, "utf8"),
          };
        },
      },
    );

    const crawledUrls = crawlResult.pages.map((p) => p.url);
    expect(crawledUrls).toContain("https://kb.example.org/");
    expect(crawledUrls).toContain("https://kb.example.org/pricing");
    expect(crawledUrls).toContain("https://kb.example.org/sla");
    expect(crawledUrls).not.toContain("https://kb.example.org/private/secret");
    expect(crawledUrls).not.toContain("https://kb.example.org/redir-priv");
    expect(crawledUrls).not.toContain("https://other-domain.org/leak");
    expect(crawledUrls).not.toContain("https://kb.example.org/depth3");
    expect(crawlResult.pages[0]?.textContent).not.toContain("evil()");
    expect(
      crawlResult.pages.some((p) =>
        p.textContent.includes("Should never be returned"),
      ),
    ).toBe(false);

    // Route-level negative auth & SSRF test
    const outsiderCrawlRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources/crawl`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: outsiderCookie,
        },
        body: JSON.stringify({ url: "https://kb.example.org/" }),
      },
    );
    expect(outsiderCrawlRes.status).toBe(403);

    const ssrfCrawlRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources/crawl`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          url: "http://169.254.169.254/latest/meta-data/",
        }),
      },
    );
    expect(ssrfCrawlRes.status).toBe(403);
  }, 30_000);

  it("P2-05: rejects mixed-dimension vector upserts and migrates agent embeddings atomically", async () => {
    const store = createPgVectorStore();
    await expect(
      store.upsert(orgId, [
        {
          id: "bad_dim_point",
          vector: Array.from({ length: 512 }, () => 0.01),
          payload: {
            workspaceId: orgId,
            agentId: primaryAgentId,
            sourceId: seededSourceId,
            chunkId: "bad_chunk",
            content: "bad dim",
            createdAt: new Date().toISOString(),
          },
        },
      ]),
    ).rejects.toThrow("Embedding dimension mismatch");

    await expect(
      store.search({
        workspaceId: orgId,
        agentId: primaryAgentId,
        denseVector: Array.from({ length: 512 }, () => 0.01),
        limit: 5,
        scoreThreshold: 0,
      }),
    ).rejects.toThrow("Embedding dimension mismatch");

    const outsiderMigrateRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources/migrate-embeddings`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: outsiderCookie,
        },
        body: JSON.stringify({
          targetModel: "text-embedding-3-large",
          targetDimensions: 1536,
        }),
      },
    );
    expect(outsiderMigrateRes.status).toBe(403);

    const badDimMigrateRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources/migrate-embeddings`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          targetModel: "deterministic-test-1536",
          targetDimensions: 512,
        }),
      },
    );
    expect(badDimMigrateRes.status).toBe(422);

    const badModelMigrateRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources/migrate-embeddings`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          targetModel: "bogus-model",
          targetDimensions: 1536,
        }),
      },
    );
    expect(badModelMigrateRes.status).toBe(422);

    // Offline vectors are lexical: never labelled with a live model (#199).
    const liveNameOfflineRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources/migrate-embeddings`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          targetModel: "text-embedding-3-large",
          targetDimensions: 1536,
        }),
      },
    );
    expect(liveNameOfflineRes.status).toBe(422);

    const migrateRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources/migrate-embeddings`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          targetModel: "deterministic-test-1536",
          targetDimensions: 1536,
        }),
      },
    );
    // The request only queues the migration; the worker does it.
    expect(migrateRes.status).toBe(202);
    const { jobId } = z
      .object({ jobId: z.string(), status: z.literal("queued") })
      .parse(await migrateRes.json());

    // A repeat joins the migration already queued.
    const repeatRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources/migrate-embeddings`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          targetModel: "deterministic-test-1536",
          targetDimensions: 1536,
        }),
      },
    );
    expect(repeatRes.status).toBe(202);
    expect(
      z.object({ jobId: z.string() }).parse(await repeatRes.json()),
    ).toEqual({ jobId });

    const jobStatus = async () => {
      const res = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources/jobs/${jobId}`,
        { headers: { origin: ORIGIN, cookie: ownerCookie } },
      );
      expect(res.status).toBe(200);
      return z
        .object({ job: z.object({ type: z.string(), status: z.string() }) })
        .parse(await res.json()).job;
    };
    expect(await jobStatus()).toEqual({ type: "migrate", status: "queued" });

    // Enough chunks for several batches: the worker embeds them one batch at
    // a time and never loads the agent's chunks at once.
    const extraChunks = 230;
    await db.insert(documentChunk).values(
      Array.from({ length: extraChunks }, (_, index) => ({
        sourceId: seededSourceId,
        workspaceId: orgId,
        agentId: primaryAgentId,
        chunkIndex: 1000 + index,
        content: `Batch chunk ${index}`,
        tokenCount: 3,
        embedding: Array.from({ length: 1536 }, () => 0.01),
      })),
    );
    const [counted] = await db
      .select({ total: count() })
      .from(documentChunk)
      .where(eq(documentChunk.sourceId, seededSourceId));
    const total = counted?.total ?? 0;
    expect(total).toBeGreaterThan(extraChunks);

    // A source still waiting to be read moves with the agent, so it is
    // later indexed with the target model, not the old one.
    const waitingSourceId = generateId();
    await db.insert(dataSource).values({
      id: waitingSourceId,
      workspaceId: orgId,
      agentId: primaryAgentId,
      type: "text",
      name: "waiting.txt",
      status: "pending",
      embeddingModel: "text-embedding-3-small",
      contentHash: `waiting_${waitingSourceId}`,
    });

    // While one of the agent's sources is being read, the migration waits.
    const [busy] = await db
      .insert(ingestionJob)
      .values({
        workspaceId: orgId,
        sourceId: waitingSourceId,
        idempotencyKey: `busy_${waitingSourceId}`,
        status: "processing",
        attempts: 1,
        startedAt: new Date(),
        heartbeatAt: new Date(),
      })
      .returning({ id: ingestionJob.id });
    expect(await claimAndProcessNextJob({}, { workspaceId: orgId })).toBeNull();
    expect(await jobStatus()).toEqual({ type: "migrate", status: "queued" });
    await db.delete(ingestionJob).where(eq(ingestionJob.id, busy?.id ?? ""));

    const embedder = createDeterministicEmbeddingProvider();
    const batchSizes: number[] = [];
    const outcomes = await drainIngestionJobs(orgId, {
      embedder: {
        ...embedder,
        getDimensions: () => embedder.getDimensions(),
        generateEmbeddings: (input) => {
          batchSizes.push(input.texts.length);
          return embedder.generateEmbeddings(input);
        },
      },
    });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ status: "ready", totalChunks: total });
    expect(batchSizes.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...batchSizes)).toBeLessThanOrEqual(100);
    expect(batchSizes.reduce((sum, size) => sum + size, 0)).toBe(total);
    expect(await jobStatus()).toEqual({ type: "migrate", status: "completed" });

    const [waiting] = await db
      .select({ embeddingModel: dataSource.embeddingModel })
      .from(dataSource)
      .where(eq(dataSource.id, waitingSourceId));
    expect(waiting?.embeddingModel).toBe("deterministic-test-1536");
    await db.delete(dataSource).where(eq(dataSource.id, waitingSourceId));

    // The staged vectors are gone once swapped in.
    const staged = await db
      .select({ chunkId: embeddingMigrationStage.chunkId })
      .from(embeddingMigrationStage)
      .where(eq(embeddingMigrationStage.jobId, jobId));
    expect(staged).toHaveLength(0);
    const [swapped] = await db
      .select({ embedding: documentChunk.embedding })
      .from(documentChunk)
      .where(
        and(
          eq(documentChunk.sourceId, seededSourceId),
          eq(documentChunk.chunkIndex, 1000),
        ),
      );
    expect(swapped?.embedding.slice(0, 3)).not.toEqual([0.01, 0.01, 0.01]);
    await db
      .delete(documentChunk)
      .where(
        and(
          eq(documentChunk.sourceId, seededSourceId),
          gte(documentChunk.chunkIndex, 1000),
        ),
      );

    const [updatedSource] = await db
      .select({ embeddingModel: dataSource.embeddingModel })
      .from(dataSource)
      .where(eq(dataSource.id, seededSourceId))
      .limit(1);
    expect(updatedSource?.embeddingModel).toBe("deterministic-test-1536");

    const [audit] = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgId),
          eq(auditEvent.action, "knowledge.embeddings_migrated"),
          eq(auditEvent.resourceId, primaryAgentId),
        ),
      )
      .limit(1);
    expect(audit).toBeDefined();

    const retrieval = await retrieveWorkspaceChunks({
      workspaceId: orgId,
      agentId: primaryAgentId,
      query: "Enterprise zero-downtime backups",
    });
    expect(retrieval.chunks.length).toBeGreaterThanOrEqual(1);
  }, 30_000);

  it("P2-05b (#40): a source added during the migration swap moves to the target model", async () => {
    const [migrateJob] = await db
      .insert(ingestionJob)
      .values({
        workspaceId: orgId,
        agentId: primaryAgentId,
        type: "migrate",
        payload: {
          targetModel: "deterministic-test-1536",
          targetDimensions: 1536,
        },
        idempotencyKey: `migrate-race:${primaryAgentId}:${generateId()}`,
        status: "queued",
        attempts: 0,
      })
      .returning({ id: ingestionJob.id });
    expect(migrateJob).toBeDefined();

    // A request adding a source holds the agent's source lock, as /inline,
    // /crawl and /upload-url do, and saves it with the model it read before
    // the swap. The swap must wait for it, then move it too.
    const racingSourceId = generateId();
    const release: Array<() => void> = [];
    const committed = new Promise<void>((resolve) => {
      release.push(resolve);
    });
    const adding = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`knowledge-sources:${primaryAgentId}`}))`,
      );
      await tx.insert(dataSource).values({
        id: racingSourceId,
        workspaceId: orgId,
        agentId: primaryAgentId,
        type: "text",
        name: "racing.txt",
        status: "pending",
        embeddingModel: "text-embedding-3-small",
        contentHash: `racing_${racingSourceId}`,
      });
      await committed;
    });

    const draining = drainIngestionJobs(orgId, {
      embedder: createDeterministicEmbeddingProvider(),
    });
    await Promise.race([
      draining,
      new Promise((resolve) => setTimeout(resolve, 1_500)),
    ]);
    for (const commit of release) commit();
    await adding;
    const outcomes = await draining;
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ status: "ready" });

    const [racing] = await db
      .select({ embeddingModel: dataSource.embeddingModel })
      .from(dataSource)
      .where(eq(dataSource.id, racingSourceId));
    await db.delete(dataSource).where(eq(dataSource.id, racingSourceId));
    expect(racing?.embeddingModel).toBe("deterministic-test-1536");
  }, 30_000);

  it("P2-06: enqueues source ingestion job cleanly for background worker claiming", async () => {
    const outsiderEnqRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources/${seededSourceId}/enqueue`,
      {
        method: "POST",
        headers: { origin: ORIGIN, cookie: outsiderCookie },
      },
    );
    expect(outsiderEnqRes.status).toBe(403);

    const queueSourceId = generateId();
    const queueContent =
      "Async worker queue documentation for API rate limits.";
    await db.insert(dataSource).values({
      id: queueSourceId,
      workspaceId: orgId,
      agentId: primaryAgentId,
      type: "text",
      name: "async-worker-test.txt",
      status: "pending",
      storagePath: `${orgId}/worker/${queueSourceId}.txt`,
      contentHash: `hash_${queueSourceId}`,
      metadata: { contentType: "text/plain", sizeBytes: queueContent.length },
    });

    const enqueueRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources/${queueSourceId}/enqueue`,
      {
        method: "POST",
        headers: { origin: ORIGIN, cookie: ownerCookie },
      },
    );
    expect(enqueueRes.status).toBe(202);
    const enqueueBody = z
      .object({
        jobId: z.string(),
        sourceId: z.string(),
        status: z.literal("queued"),
      })
      .parse(await enqueueRes.json());

    const outcome = await claimAndProcessNextJob(
      {
        parser: {
          supportsContentType: () => true,
          async parse() {
            return {
              text: queueContent,
              totalPages: 1,
              extractedTablesCount: 0,
              contentHash: `parsed_${queueSourceId}`,
              executionDurationMs: 5,
              chunks: [
                {
                  content: queueContent,
                  pageNumber: 1,
                  heading: "Queue",
                  metadata: { chunkIndex: 0, tokenCount: 10 },
                },
              ],
            };
          },
        },
      },
      { workspaceId: orgId },
    );
    expect(outcome?.sourceId).toBe(queueSourceId);
    expect(outcome?.status).toBe("ready");

    const [jobRow] = await db
      .select({ status: ingestionJob.status })
      .from(ingestionJob)
      .where(eq(ingestionJob.id, enqueueBody.jobId))
      .limit(1);
    expect(jobRow?.status).toBe("completed");
  }, 30_000);

  it("P2-07 (#40): inline text and content resync only queue a job (202, fast); one active job per source", async () => {
    const sourcesUrl = `${ORIGIN}/api/organizations/${orgId}/agents/${primaryAgentId}/sources`;
    const post = (path: string, body: unknown) =>
      appRouter.request(`${sourcesUrl}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify(body),
      });
    const queuedSchema = z.object({
      jobId: z.string(),
      sourceId: z.string(),
      status: z.literal("queued"),
    });

    const content = "Queued inline text about weekend opening hours.";
    let started = performance.now();
    const inlineRes = await post("/inline", {
      name: "hours.txt",
      type: "text",
      contentType: "text/plain",
      content,
    });
    expect(performance.now() - started).toBeLessThan(300);
    expect(inlineRes.status).toBe(202);
    const queued = queuedSchema.parse(await inlineRes.json());

    const [job] = await db
      .select()
      .from(ingestionJob)
      .where(eq(ingestionJob.id, queued.jobId));
    expect(job).toMatchObject({ type: "inline", status: "queued" });
    // Same text, same key: no clock in it.
    expect(job?.idempotencyKey).toBe(
      `${queued.sourceId}:${createHash("sha256").update(content).digest("hex")}`,
    );

    // The partial unique index refuses a second active job for the source.
    const duplicate = await db
      .insert(ingestionJob)
      .values({
        workspaceId: orgId,
        sourceId: queued.sourceId,
        idempotencyKey: "duplicate",
        status: "queued",
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(duplicate).toMatchObject({
      cause: { constraint_name: "ingestion_job_one_active_per_source_idx" },
    });
    // And the API answers 409 while the run is queued.
    const busyRes = await post(`/${queued.sourceId}/resync`, {
      content: "Changed while queued.",
    });
    expect(busyRes.status).toBe(409);

    // Nothing was indexed inside the request.
    const [pending] = await db
      .select({
        status: dataSource.status,
        totalChunks: dataSource.totalChunks,
      })
      .from(dataSource)
      .where(eq(dataSource.id, queued.sourceId));
    expect(pending).toEqual({ status: "pending", totalChunks: 0 });

    const [indexed] = await drainIngestionJobs(orgId);
    expect(indexed).toMatchObject({
      sourceId: queued.sourceId,
      status: "ready",
    });

    started = performance.now();
    const resyncRes = await post(`/${queued.sourceId}/resync`, {
      content: "Weekend opening hours are now ten to six.",
    });
    expect(performance.now() - started).toBeLessThan(300);
    expect(resyncRes.status).toBe(202);
    const resynced = queuedSchema.parse(await resyncRes.json());
    // A ready source keeps serving its chunks while the new text waits.
    const [stillReady] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(eq(dataSource.id, queued.sourceId));
    expect(stillReady?.status).toBe("ready");

    const [reindexed] = await drainIngestionJobs(orgId);
    expect(reindexed?.status).toBe("ready");
    const [done] = await db
      .select({
        status: ingestionJob.status,
        type: ingestionJob.type,
        payload: ingestionJob.payload,
      })
      .from(ingestionJob)
      .where(eq(ingestionJob.id, resynced.jobId));
    // A finished job keeps no copy of the text.
    expect(done).toEqual({
      status: "completed",
      type: "inline",
      payload: null,
    });
  }, 30_000);

  it("P2-17: exposes entitlements, blocks over-quota agent creation and monthly chat messages, and unlocks on plan upgrade", async () => {
    const outsiderEntRes = await appRouter.request(
      `${ORIGIN}/api/billing/entitlements?referenceId=${orgId}`,
      { headers: { origin: ORIGIN, cookie: outsiderCookie } },
    );
    expect(outsiderEntRes.status).toBe(403);

    const entRes = await appRouter.request(
      `${ORIGIN}/api/billing/entitlements?referenceId=${orgId}`,
      { headers: { origin: ORIGIN, cookie: ownerCookie } },
    );
    expect(entRes.status).toBe(200);
    const entBody = z
      .object({
        plan: z.string(),
        limits: z.object({
          maxAgents: z.number(),
          maxMonthlyMessages: z.number(),
        }),
        usage: z.object({
          agentsCount: z.number(),
          monthlyMessagesUsed: z.number(),
          storageBytesUsed: z.number(),
          activeCredits: z.number(),
        }),
      })
      .parse(await entRes.json());
    expect(entBody.plan).toBe("free");
    expect(entBody.limits.maxAgents).toBe(3);
    expect(entBody.limits.maxMonthlyMessages).toBe(100);
    expect(entBody.usage.agentsCount).toBe(1);
    expect(entBody.usage.activeCredits).toBe(0);

    // Create 2 more agents to reach FREE limit (3)
    for (const num of [2, 3]) {
      const res = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgId}/agents`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerCookie,
          },
          body: JSON.stringify({
            name: `Slice3A Agent ${num}`,
            slug: `s3a-agent-${num}-${RUN_ID}`,
          }),
        },
      );
      expect(res.status).toBe(201);
    }

    // 4th agent blocked on FREE plan (402)
    const blockedAgentRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "Slice3A Agent Over Quota",
          slug: `s3a-agent-over-${RUN_ID}`,
        }),
      },
    );
    expect(blockedAgentRes.status).toBe(402);

    // Upgrade orgId to active PREMIUM subscription -> lifts agent quota immediately
    const custId = generateId();
    await db.insert(customer).values({
      id: custId,
      referenceId: orgId,
      externalId: `cus_test_${RUN_ID}`,
      provider: "stripe",
    });
    await db.insert(subscription).values({
      customerId: custId,
      externalId: `sub_test_${RUN_ID}`,
      variantId: PREMIUM_MONTHLY_VARIANT,
      status: "active",
      store: "stripe",
      periodStartsAt: new Date(Date.now() - 86_400_000),
      periodEndsAt: new Date(Date.now() + 29 * 86_400_000),
    });

    const upgradedAgentRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "Slice3A Agent 4 Upgraded",
          slug: `s3a-agent-4-${RUN_ID}`,
        }),
      },
    );
    expect(upgradedAgentRes.status).toBe(201);

    // Monthly message quota enforcement on orgIdQuota
    const qAgentRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgIdQuota}/agents`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "Quota Chat Agent",
          slug: `quota-chat-${RUN_ID}`,
        }),
      },
    );
    expect(qAgentRes.status).toBe(201);
    const qAgentId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await qAgentRes.json()).agent.id;

    const qInlineRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgIdQuota}/agents/${qAgentId}/sources/inline`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "quota-kb.txt",
          type: "text",
          contentType: "text/plain",
          content:
            "Baynun Premium plan includes 5000 monthly agent messages and 500MB storage.",
        }),
      },
    );
    expect(qInlineRes.status).toBe(202);
    expect(await drainIngestionJobs(orgIdQuota)).toMatchObject([
      { status: "ready" },
    ]);

    // Seed 100 agent messages in current UTC month to hit FREE monthly cap
    const seedConvId = generateId();
    await db.insert(conversation).values({
      id: seedConvId,
      workspaceId: orgIdQuota,
      agentId: qAgentId,
      visitorId: `vis_${RUN_ID}`,
      channel: "playground",
      status: "active",
    });
    await db.insert(message).values(
      Array.from({ length: 100 }, (_v, i) => ({
        conversationId: seedConvId,
        senderType: "agent" as const,
        content: `Seeded agent message ${i}`,
      })),
    );

    const overQuotaChatRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgIdQuota}/agents/${qAgentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          messages: [
            { role: "user", content: "What does Baynun Premium include?" },
          ],
        }),
      },
    );
    expect(overQuotaChatRes.status).toBe(200);
    expect(overQuotaChatRes.headers.get("X-Quota-Exceeded")).toBe("true");
    const overQuotaText = await overQuotaChatRes.text();
    expect(overQuotaText).toContain("Monthly message limit reached");

    // Storage quota enforcement on FREE plan (25 MB limit)
    const bigStorageSourceId = generateId();
    await db.insert(dataSource).values({
      id: bigStorageSourceId,
      workspaceId: orgIdQuota,
      agentId: qAgentId,
      type: "file",
      name: "large-seed.pdf",
      status: "ready",
      contentHash: `big_storage_${RUN_ID}`,
      metadata: { sizeBytes: 26_200_000 },
    });

    const overStorageInlineRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgIdQuota}/agents/${qAgentId}/sources/inline`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "over-storage.txt",
          type: "text",
          contentType: "text/plain",
          content: "x".repeat(20_000),
        }),
      },
    );
    expect(overStorageInlineRes.status).toBe(402);

    const overStorageUploadRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgIdQuota}/agents/${qAgentId}/sources/upload-url`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          filename: "over-storage.pdf",
          contentType: "application/pdf",
          sizeBytes: 20_000,
        }),
      },
    );
    expect(overStorageUploadRes.status).toBe(402);

    // Upgrade orgIdQuota -> chat succeeds immediately without quota block
    const qCustId = generateId();
    await db.insert(customer).values({
      id: qCustId,
      referenceId: orgIdQuota,
      externalId: `cus_q_${RUN_ID}`,
      provider: "stripe",
    });
    await db.insert(subscription).values({
      customerId: qCustId,
      externalId: `sub_q_${RUN_ID}`,
      variantId: PREMIUM_MONTHLY_VARIANT,
      status: "active",
      store: "stripe",
      periodStartsAt: new Date(Date.now() - 86_400_000),
      periodEndsAt: new Date(Date.now() + 29 * 86_400_000),
    });

    const unblockedChatRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgIdQuota}/agents/${qAgentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          messages: [
            { role: "user", content: "What does Baynun Premium include?" },
          ],
        }),
      },
    );
    expect(unblockedChatRes.status).toBe(200);
    expect(unblockedChatRes.headers.get("X-Quota-Exceeded")).toBeNull();
    const unblockedText = await unblockedChatRes.text();
    expect(unblockedText).toContain("5000 monthly agent messages");

    const upgradedStorageInlineRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgIdQuota}/agents/${qAgentId}/sources/inline`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "upgraded-storage.txt",
          type: "text",
          contentType: "text/plain",
          content: "x".repeat(20_000),
        }),
      },
    );
    expect(upgradedStorageInlineRes.status).toBe(202);
    expect(await drainIngestionJobs(orgIdQuota)).toMatchObject([
      { status: "ready" },
    ]);
  }, 30_000);
});
