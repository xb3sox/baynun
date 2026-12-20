import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { claimAndProcessNextJob, retryDelayMs } from "@workspace/api/worker";
import { eq, inArray, sql } from "@workspace/db";
import {
  agent,
  dataSource,
  documentChunk,
  ingestionJob,
  organization,
} from "@workspace/db/schema";
import { createDatabase, db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import {
  createPostgresJobQueue,
  reapStaleIngestionJobs,
  runWorker,
} from "../index";

import type { IndexerDependencies } from "@workspace/api/worker";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const ORG_ID = `wrk_lease_${RUN_ID}`;
const AGENT_ID = `wrk_lease_agt_${RUN_ID}`;

/** Scoped to this org, no Moyasar pass, no liveness file. */
const quietLoop = {
  workspaceId: ORG_ID,
  pollIntervalMs: 10,
  billingReconcile: null,
  livenessFile: null,
};

async function waitFor(check: () => Promise<boolean> | boolean) {
  const deadline = Date.now() + 10_000;
  while (!(await check()) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function seedSource(status: "pending" | "indexing" = "pending") {
  const id = generateId();
  await db.insert(dataSource).values({
    id,
    workspaceId: ORG_ID,
    agentId: AGENT_ID,
    type: "text",
    name: `${id}.txt`,
    status,
    storagePath: `${ORG_ID}/worker/${id}.txt`,
    contentHash: `lease_${id}`,
    metadata: { contentType: "text/plain", sizeBytes: 10 },
  });
  return id;
}

const TEXT = "Lease fenced ingestion text.";

/** A parser that hangs until released, then fails (or parses one chunk). */
function stalledParser(then: "fail" | "parse" = "fail") {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { started: false, resumed: false, embedded: false };
  const deps: IndexerDependencies = {
    parser: {
      supportsContentType: () => true,
      async parse() {
        state.started = true;
        await gate;
        state.resumed = true;
        if (then === "fail") throw new Error("released");
        return {
          text: TEXT,
          totalPages: 1,
          extractedTablesCount: 0,
          contentHash: `parsed_${generateId()}`,
          executionDurationMs: 1,
          chunks: [
            {
              content: TEXT,
              pageNumber: 1,
              heading: "Lease",
              metadata: { chunkIndex: 0, tokenCount: 6 },
            },
          ],
        };
      },
    },
    embedder: {
      getDimensions: () => 1536,
      async generateEmbeddings(input) {
        state.embedded = true;
        return {
          model: "deterministic-test-1536",
          dimensions: 1536,
          totalTokens: 6,
          embeddings: input.texts.map((_text, index) => ({
            index,
            tokenCount: 6,
            embedding: Array.from({ length: 1536 }, (_v, d) =>
              d === 0 ? 1 : 0,
            ),
          })),
        };
      },
    },
  };
  return { deps, state, release: () => release?.() };
}

async function jobRow(jobId: string) {
  const [row] = await db
    .select()
    .from(ingestionJob)
    .where(eq(ingestionJob.id, jobId));
  return row;
}

/** Parks a job as terminal so later claims in this org see an empty queue. */
async function retire(jobIds: string[]) {
  await db
    .update(ingestionJob)
    .set({ status: "failed" })
    .where(inArray(ingestionJob.id, jobIds));
}

describe("worker lease, backoff and shutdown", () => {
  beforeAll(async () => {
    await db.insert(organization).values({
      id: ORG_ID,
      name: `Lease Org ${RUN_ID}`,
      slug: `lease-org-${RUN_ID}`,
      createdAt: new Date(),
    });
    await db.insert(agent).values({
      id: AGENT_ID,
      workspaceId: ORG_ID,
      name: "Lease Test Agent",
      slug: `lease-agent-${RUN_ID}`,
      status: "draft",
    });
  }, 30_000);

  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, ORG_ID));
  }, 30_000);

  it("backs off exponentially up to a ceiling", () => {
    expect(retryDelayMs(1)).toBe(30_000);
    expect(retryDelayMs(2)).toBe(60_000);
    expect(retryDelayMs(3)).toBe(120_000);
    expect(retryDelayMs(20)).toBe(15 * 60_000);
  });

  it("never reaps a job whose heartbeat is fresh, however old its start", async () => {
    const liveSource = await seedSource("indexing");
    const deadSource = await seedSource("indexing");
    const longAgo = new Date(Date.now() - 60 * 60_000);
    const [live] = await db
      .insert(ingestionJob)
      .values({
        workspaceId: ORG_ID,
        sourceId: liveSource,
        idempotencyKey: `live_${liveSource}`,
        status: "processing",
        attempts: 1,
        startedAt: longAgo,
        heartbeatAt: new Date(),
      })
      .returning({ id: ingestionJob.id });
    const [dead] = await db
      .insert(ingestionJob)
      .values({
        workspaceId: ORG_ID,
        sourceId: deadSource,
        idempotencyKey: `dead_${deadSource}`,
        status: "processing",
        attempts: 1,
        startedAt: longAgo,
        heartbeatAt: new Date(Date.now() - 20 * 60_000),
      })
      .returning({ id: ingestionJob.id });

    const reaped = await reapStaleIngestionJobs(15 * 60_000, {
      workspaceId: ORG_ID,
    });
    expect(reaped).toEqual({ requeued: 1, failed: 0 });

    const rows = await db
      .select({ id: ingestionJob.id, status: ingestionJob.status })
      .from(ingestionJob)
      .where(inArray(ingestionJob.id, [live!.id, dead!.id]));
    const statusOf = (id: string) => rows.find((r) => r.id === id)?.status;
    expect(statusOf(live!.id)).toBe("processing");
    expect(statusOf(dead!.id)).toBe("queued");
    // A requeued job backs off like any retry instead of being reclaimed now.
    expect((await jobRow(dead!.id))?.nextAttemptAt?.getTime()).toBeGreaterThan(
      Date.now() + retryDelayMs(1) - 5_000,
    );
    expect(
      await claimAndProcessNextJob(stalledParser().deps, {
        workspaceId: ORG_ID,
      }),
    ).toBeNull();
    await retire([live!.id, dead!.id]);
  }, 30_000);

  it("skips an expired job whose row is still locked instead of waiting on it", async () => {
    const sourceId = await seedSource("indexing");
    const [locked] = await db
      .insert(ingestionJob)
      .values({
        workspaceId: ORG_ID,
        sourceId,
        idempotencyKey: `locked_${sourceId}`,
        status: "processing",
        attempts: 1,
        startedAt: new Date(Date.now() - 60 * 60_000),
        heartbeatAt: new Date(Date.now() - 60 * 60_000),
      })
      .returning({ id: ingestionJob.id });
    let reap: Promise<unknown> = Promise.resolve();
    const reaped = await db.transaction(async (tx) => {
      // An abandoned attempt still holds the row.
      await tx
        .select({ id: ingestionJob.id })
        .from(ingestionJob)
        .where(eq(ingestionJob.id, locked!.id))
        .for("update");
      reap = reapStaleIngestionJobs(15 * 60_000, { workspaceId: ORG_ID });
      // Bounded: if the reaper waited on the lock, release it and fail.
      return Promise.race([
        reap,
        new Promise((r) => setTimeout(() => r("blocked"), 5_000)),
      ]);
    });
    await reap;
    expect(reaped).toEqual({ requeued: 0, failed: 0 });
    expect(
      await reapStaleIngestionJobs(15 * 60_000, { workspaceId: ORG_ID }),
    ).toEqual({ requeued: 1, failed: 0 });
    await retire([locked!.id]);
  }, 30_000);

  it.each(["parse", "fail"] as const)(
    "an attempt that lost its lease writes nothing when it finishes (%s)",
    async (then) => {
      const sourceId = await seedSource();
      const { jobId } = await createPostgresJobQueue().enqueue({
        workspaceId: ORG_ID,
        sourceId,
        idempotencyKey: `fence_${then}_${sourceId}`,
      });
      const stall = stalledParser(then);
      const run = claimAndProcessNextJob(stall.deps, { workspaceId: ORG_ID });
      try {
        await waitFor(() => stall.state.started);
        expect(stall.state.started).toBe(true);
        // Meanwhile the lease expired and another worker reclaimed the job.
        await db
          .update(ingestionJob)
          .set({ attempts: 2, heartbeatAt: new Date() })
          .where(eq(ingestionJob.id, jobId));
      } finally {
        stall.release();
      }
      expect((await run)?.status).toBe("failed");

      const job = await jobRow(jobId);
      expect(job?.status).toBe("processing");
      expect(job?.attempts).toBe(2);
      expect(job?.completedAt).toBeNull();
      const chunks = await db
        .select({ id: documentChunk.id })
        .from(documentChunk)
        .where(eq(documentChunk.sourceId, sourceId));
      expect(chunks).toHaveLength(0);
      const [source] = await db
        .select({ status: dataSource.status })
        .from(dataSource)
        .where(eq(dataSource.id, sourceId));
      expect(source?.status).toBe("indexing");
      await retire([jobId]);
    },
    30_000,
  );

  it("abandons an attempt past its time limit and releases the job for a retry", async () => {
    const sourceId = await seedSource();
    const { jobId } = await createPostgresJobQueue().enqueue({
      workspaceId: ORG_ID,
      sourceId,
      idempotencyKey: `deadline_${sourceId}`,
    });
    const stall = stalledParser("parse");
    try {
      const outcome = await claimAndProcessNextJob(stall.deps, {
        workspaceId: ORG_ID,
        maxAttemptMs: 100,
      });
      expect(outcome?.status).toBe("failed");
      expect(stall.state.started).toBe(true);
      const job = await jobRow(jobId);
      expect(job?.status).toBe("queued");
      expect(job?.nextAttemptAt?.getTime()).toBeGreaterThan(Date.now());
    } finally {
      stall.release();
    }
    // The abandoned run wakes up but starts no billable embedding work and
    // writes nothing: its lease is gone.
    await waitFor(() => stall.state.resumed);
    expect(stall.state.resumed).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect(stall.state.embedded).toBe(false);
    expect((await jobRow(jobId))?.status).toBe("queued");
    const chunks = await db
      .select({ id: documentChunk.id })
      .from(documentChunk)
      .where(eq(documentChunk.sourceId, sourceId));
    expect(chunks).toHaveLength(0);
    const [source] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(eq(dataSource.id, sourceId));
    expect(source?.status).toBe("pending");
    await retire([jobId]);
  }, 30_000);

  it("keeps at most one heartbeat waiting while the job row is locked", async () => {
    const sourceId = await seedSource();
    const { jobId } = await createPostgresJobQueue().enqueue({
      workspaceId: ORG_ID,
      sourceId,
      idempotencyKey: `pile_${sourceId}`,
    });
    const stall = stalledParser();
    const run = claimAndProcessNextJob(stall.deps, {
      workspaceId: ORG_ID,
      heartbeatIntervalMs: 10,
    });
    let waiting = Number.POSITIVE_INFINITY;
    // Its own connection with a timeout: piled-up heartbeats could exhaust
    // the shared pool, and the probe must not wait on them.
    const probe = createDatabase(undefined, {
      max: 1,
      connection: { statement_timeout: 5_000 },
    });
    try {
      await waitFor(() => stall.state.started);
      await db.transaction(async (tx) => {
        await tx
          .select({ id: ingestionJob.id })
          .from(ingestionJob)
          .where(eq(ingestionJob.id, jobId))
          .for("update");
        const [holder] = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
        await new Promise((r) => setTimeout(r, 300));
        // Every session blocked, directly or behind another waiter, by this
        // transaction: other suites sharing the database cannot change the
        // count, and renewals queued behind the first waiter are included.
        const rows = await probe.execute(sql`
          WITH RECURSIVE blocked(pid) AS (
            SELECT pid FROM pg_stat_activity
            WHERE ${(holder as { pid: number }).pid}::int = ANY(pg_blocking_pids(pid))
            UNION
            SELECT a.pid FROM pg_stat_activity a
            JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
          )
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE pid IN (SELECT pid FROM blocked)
            AND query ILIKE '%"heartbeat_at"%'
        `);
        waiting = (rows[0] as { n: number } | undefined)?.n ?? 0;
      });
    } finally {
      stall.release();
      await run;
      await probe.$client.end({ timeout: 5 });
    }
    // Exactly one: a renewal did reach the lock, and no more piled up.
    expect(waiting).toBe(1);
    await retire([jobId]);
  }, 30_000);

  it("an attempt that loses its lease before its deadline starts no embedding work", async () => {
    const sourceId = await seedSource();
    const { jobId } = await createPostgresJobQueue().enqueue({
      workspaceId: ORG_ID,
      sourceId,
      idempotencyKey: `lost_${sourceId}`,
    });
    const stall = stalledParser("parse");
    const run = claimAndProcessNextJob(stall.deps, {
      workspaceId: ORG_ID,
      heartbeatIntervalMs: 20,
    });
    try {
      await waitFor(() => stall.state.started);
      expect(stall.state.started).toBe(true);
      // The reaper requeued it and another worker reclaimed it.
      await db
        .update(ingestionJob)
        .set({ attempts: 2, heartbeatAt: new Date() })
        .where(eq(ingestionJob.id, jobId));
    } finally {
      stall.release();
    }
    expect((await run)?.status).toBe("failed");
    expect(stall.state.resumed).toBe(true);
    expect(stall.state.embedded).toBe(false);
    await retire([jobId]);
  }, 30_000);

  it("a result transaction blocked past the deadline rolls back instead of committing", async () => {
    const sourceId = await seedSource();
    await db.insert(documentChunk).values({
      sourceId,
      workspaceId: ORG_ID,
      agentId: AGENT_ID,
      chunkIndex: 0,
      content: "previous chunk",
      tokenCount: 2,
      embedding: Array.from({ length: 1536 }, (_v, d) => (d === 0 ? 1 : 0)),
    });
    const { jobId } = await createPostgresJobQueue().enqueue({
      workspaceId: ORG_ID,
      sourceId,
      idempotencyKey: `blocked_${sourceId}`,
    });

    // Another transaction holds the old chunk, so the attempt's final
    // transaction (which replaces chunks) blocks while holding the job row.
    let unlock: (() => void) | undefined;
    const unlocked = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    let chunkLocked = false;
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: documentChunk.id })
        .from(documentChunk)
        .where(eq(documentChunk.sourceId, sourceId))
        .for("update");
      chunkLocked = true;
      await unlocked;
    });
    let outcome: Awaited<ReturnType<typeof claimAndProcessNextJob>> = null;
    try {
      await waitFor(() => chunkLocked);
      const stall = stalledParser("parse");
      stall.release();
      outcome = await claimAndProcessNextJob(stall.deps, {
        workspaceId: ORG_ID,
        maxAttemptMs: 500,
      });
      expect(stall.state.embedded).toBe(true);
    } finally {
      unlock?.();
      await holder;
    }
    expect(outcome?.status).toBe("failed");

    // Unblocked after the worker reported the timeout: nothing commits.
    await new Promise((r) => setTimeout(r, 500));
    expect((await jobRow(jobId))?.status).not.toBe("completed");
    const chunks = await db
      .select({ content: documentChunk.content })
      .from(documentChunk)
      .where(eq(documentChunk.sourceId, sourceId));
    expect(chunks).toEqual([{ content: "previous chunk" }]);
    await retire([jobId]);
  }, 30_000);

  it("hands a job back untouched when shutdown began during the claim", async () => {
    const sourceId = await seedSource();
    const { jobId } = await createPostgresJobQueue().enqueue({
      workspaceId: ORG_ID,
      sourceId,
      idempotencyKey: `shutdown_${sourceId}`,
    });
    const stall = stalledParser();
    stall.release();
    const shutdown = new AbortController();
    shutdown.abort();
    const outcome = await claimAndProcessNextJob(stall.deps, {
      workspaceId: ORG_ID,
      signal: shutdown.signal,
    });
    expect(outcome).toBeNull();
    expect(stall.state.started).toBe(false);
    const job = await jobRow(jobId);
    expect(job?.status).toBe("queued");
    expect(job?.attempts).toBe(0);
    expect(job?.nextAttemptAt).toBeNull();
    await retire([jobId]);
  }, 30_000);

  it("an abandoned attempt never starts parsing after a blocked first write", async () => {
    const sourceId = await seedSource();
    const { jobId } = await createPostgresJobQueue().enqueue({
      workspaceId: ORG_ID,
      sourceId,
      idempotencyKey: `first_${sourceId}`,
    });
    // Another transaction holds the source row, so the attempt's first
    // write (pending -> indexing) blocks past the deadline.
    let unlock: (() => void) | undefined;
    const unlocked = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    let sourceLocked = false;
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: dataSource.id })
        .from(dataSource)
        .where(eq(dataSource.id, sourceId))
        .for("update");
      sourceLocked = true;
      await unlocked;
    });
    const stall = stalledParser();
    stall.release();
    try {
      await waitFor(() => sourceLocked);
      const outcome = await claimAndProcessNextJob(stall.deps, {
        workspaceId: ORG_ID,
        maxAttemptMs: 300,
      });
      expect(outcome?.status).toBe("failed");
    } finally {
      unlock?.();
      await holder;
    }
    await new Promise((r) => setTimeout(r, 500));
    expect(stall.state.started).toBe(false);
    const [source] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(eq(dataSource.id, sourceId));
    expect(source?.status).toBe("pending");
    await retire([jobId]);
  }, 30_000);

  it("stops on memory pressure even while a job hangs", async () => {
    const sourceId = await seedSource();
    const { jobId } = await createPostgresJobQueue().enqueue({
      workspaceId: ORG_ID,
      sourceId,
      idempotencyKey: `rss_${sourceId}`,
    });
    const stall = stalledParser();
    let rssMb = 100;
    let poolClosed = 0;
    const run = runWorker({
      ...quietLoop,
      deps: stall.deps,
      maxRssMb: 512,
      readRssMb: () => rssMb,
      memoryCheckIntervalMs: 10,
      drainTimeoutMs: 50,
      closePool: async () => {
        poolClosed += 1;
      },
    });
    try {
      await waitFor(() => stall.state.started);
      expect(stall.state.started).toBe(true);
      rssMb = 900;
      expect(await run).toBe(1);
      expect(poolClosed).toBe(1);
    } finally {
      rssMb = 900;
      stall.release();
      await run;
    }
    await waitFor(async () => (await jobRow(jobId))?.status !== "processing");
    await retire([jobId]);
  }, 30_000);

  it("refreshes the heartbeat while a job runs", async () => {
    const sourceId = await seedSource();
    const { jobId } = await createPostgresJobQueue().enqueue({
      workspaceId: ORG_ID,
      sourceId,
      idempotencyKey: `hb_${sourceId}`,
    });
    const leaseOf = async () => {
      const [row] = await db
        .select({
          startedAt: ingestionJob.startedAt,
          heartbeatAt: ingestionJob.heartbeatAt,
        })
        .from(ingestionJob)
        .where(eq(ingestionJob.id, jobId));
      return {
        startedAt: row?.startedAt?.getTime() ?? Number.POSITIVE_INFINITY,
        heartbeatAt: row?.heartbeatAt?.getTime() ?? 0,
      };
    };
    const stall = stalledParser();
    const run = claimAndProcessNextJob(stall.deps, {
      workspaceId: ORG_ID,
      heartbeatIntervalMs: 20,
    });
    try {
      await waitFor(() => stall.state.started);
      await waitFor(async () => {
        const lease = await leaseOf();
        return lease.heartbeatAt > lease.startedAt;
      });
      const lease = await leaseOf();
      expect(lease.heartbeatAt).toBeGreaterThan(lease.startedAt);
    } finally {
      stall.release();
      await run;
    }
    await retire([jobId]);
  }, 30_000);

  it("exits 1 under memory pressure instead of looping, and closes the pool", async () => {
    let poolClosed = 0;
    const exitCode = await runWorker({
      ...quietLoop,
      maxRssMb: 0,
      closePool: async () => {
        poolClosed += 1;
      },
    });
    expect(exitCode).toBe(1);
    expect(poolClosed).toBe(1);
  }, 30_000);

  it("drains cleanly on shutdown and writes the liveness file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "baynun-worker-"));
    const livenessFile = join(dir, "alive");
    const controller = new AbortController();
    let poolClosed = 0;
    try {
      const run = runWorker({
        ...quietLoop,
        livenessFile,
        signal: controller.signal,
        closePool: async () => {
          poolClosed += 1;
        },
      });
      const exists = async () =>
        stat(livenessFile).then(
          () => true,
          () => false,
        );
      await waitFor(exists);
      expect(await exists()).toBe(true);
      controller.abort();
      expect(await run).toBe(0);
      expect(poolClosed).toBe(1);
    } finally {
      controller.abort();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("gives up after the drain deadline when a job hangs, and still closes the pool", async () => {
    const sourceId = await seedSource();
    const { jobId } = await createPostgresJobQueue().enqueue({
      workspaceId: ORG_ID,
      sourceId,
      idempotencyKey: `drain_${sourceId}`,
    });
    const stall = stalledParser();
    const controller = new AbortController();
    let poolClosed = 0;
    const run = runWorker({
      ...quietLoop,
      deps: stall.deps,
      drainTimeoutMs: 50,
      signal: controller.signal,
      closePool: async () => {
        poolClosed += 1;
      },
    });
    try {
      await waitFor(() => stall.state.started);
      expect(stall.state.started).toBe(true);
      const abortedAt = Date.now();
      controller.abort();
      expect(await run).toBe(1);
      expect(Date.now() - abortedAt).toBeLessThan(5_000);
      expect(poolClosed).toBe(1);
    } finally {
      controller.abort();
      stall.release();
      await run;
    }
    // Let the released job settle before parking it.
    await waitFor(async () => {
      const [row] = await db
        .select({ status: ingestionJob.status })
        .from(ingestionJob)
        .where(eq(ingestionJob.id, jobId));
      return row?.status !== "processing";
    });
    await retire([jobId]);
  }, 30_000);
});
