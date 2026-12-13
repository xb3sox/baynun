import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  enqueueDueSourceResyncs,
  insertActiveSourceJob,
  nextSyncAt,
  SYNC_INTERVAL_MS,
} from "@workspace/api/knowledge-schedule";
import { eq, inArray, sql } from "@workspace/db";
import {
  agent,
  dataSource,
  ingestionJob,
  organization,
  sallaResyncRequest,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { createPostgresJobQueue, runSourceScheduleLoop } from "../index";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const ORG_ID = `wrk_sched_${RUN_ID}`;
const AGENT_ID = `wrk_sched_agt_${RUN_ID}`;
const CAPPED_ORG_ID = `wrk_sched_cap_${RUN_ID}`;
const CAPPED_AGENT_ID = `wrk_sched_cap_agt_${RUN_ID}`;
const HOUR = 60 * 60 * 1000;

const allowAll = () => Promise.resolve(true);

interface SeedInput {
  id?: string;
  workspaceId?: string;
  agentId?: string;
  syncSchedule?: string | null;
  lastSyncedAt?: Date | null;
  status?: "pending" | "indexing" | "ready" | "failed";
  type?: "url" | "file";
}

async function seedSource(input: SeedInput = {}) {
  const id = input.id ?? generateId();
  const type = input.type ?? "url";
  await db.insert(dataSource).values({
    id,
    workspaceId: input.workspaceId ?? ORG_ID,
    agentId: input.agentId ?? AGENT_ID,
    type,
    name: `https://${id}.example.com`,
    status: input.status ?? "ready",
    storagePath: type === "file" ? `${ORG_ID}/sched/${id}.txt` : null,
    contentHash: `sched_${id}`,
    syncSchedule:
      input.syncSchedule === undefined ? "hourly" : input.syncSchedule,
    lastSyncedAt:
      input.lastSyncedAt === undefined
        ? new Date(Date.now() - 2 * HOUR)
        : input.lastSyncedAt,
    createdAt: new Date(Date.now() - 30 * 24 * HOUR),
    metadata:
      type === "url"
        ? { seedUrl: `https://${id}.example.com/` }
        : { contentType: "text/plain", sizeBytes: 10 },
  });
  return id;
}

/** A promise the test settles by hand, to hold a transaction open. */
function deferred() {
  let resolve: (() => void) | undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve: () => resolve?.() };
}

async function jobsFor(sourceIds: string[]) {
  return db
    .select({ sourceId: ingestionJob.sourceId, status: ingestionJob.status })
    .from(ingestionJob)
    .where(inArray(ingestionJob.sourceId, sourceIds));
}

describe("scheduled source re-sync", () => {
  beforeAll(async () => {
    await db.insert(organization).values([
      {
        id: ORG_ID,
        name: `Schedule Org ${RUN_ID}`,
        slug: `schedule-org-${RUN_ID}`,
        createdAt: new Date(),
      },
      {
        id: CAPPED_ORG_ID,
        name: `Schedule Capped Org ${RUN_ID}`,
        slug: `schedule-capped-org-${RUN_ID}`,
        createdAt: new Date(),
      },
    ]);
    await db.insert(agent).values([
      {
        id: AGENT_ID,
        workspaceId: ORG_ID,
        name: "Schedule Agent",
        slug: `schedule-agent-${RUN_ID}`,
        status: "draft",
      },
      {
        id: CAPPED_AGENT_ID,
        workspaceId: CAPPED_ORG_ID,
        name: "Schedule Capped Agent",
        slug: `schedule-capped-agent-${RUN_ID}`,
        status: "draft",
      },
    ]);
  });

  afterAll(async () => {
    await db
      .delete(organization)
      .where(inArray(organization.id, [ORG_ID, CAPPED_ORG_ID]));
  });

  it("computes the next run from the latest sync or attempt", () => {
    const base = {
      type: "url",
      storagePath: null,
      metadata: { seedUrl: "https://example.com/" },
      createdAt: new Date("2026-01-01T00:00:00Z"),
      lastSyncedAt: new Date("2026-01-02T00:00:00Z"),
    };
    expect(nextSyncAt({ ...base, syncSchedule: "daily" })?.toISOString()).toBe(
      "2026-01-03T00:00:00.000Z",
    );
    expect(
      nextSyncAt(
        { ...base, syncSchedule: "hourly" },
        new Date("2026-01-05T00:00:00Z"),
      )?.toISOString(),
    ).toBe("2026-01-05T01:00:00.000Z");
    expect(
      nextSyncAt({ ...base, syncSchedule: "weekly", lastSyncedAt: null }),
    ).toEqual(new Date(base.createdAt.getTime() + SYNC_INTERVAL_MS.weekly));
    expect(nextSyncAt({ ...base, syncSchedule: "manual" })).toBeNull();
    expect(nextSyncAt({ ...base, syncSchedule: null })).toBeNull();
    // Only a website is read again on a schedule.
    expect(
      nextSyncAt({
        ...base,
        type: "file",
        storagePath: "a/b.txt",
        syncSchedule: "daily",
      }),
    ).toBeNull();
  });

  it("queues only due website sources, once", async () => {
    const due = await seedSource();
    const failedDue = await seedSource({ status: "failed" });
    const fresh = await seedSource({
      lastSyncedAt: new Date(Date.now() - 10 * 60 * 1000),
    });
    const manual = await seedSource({ syncSchedule: "manual" });
    const unscheduled = await seedSource({ syncSchedule: null });
    const file = await seedSource({ type: "file" });
    const indexing = await seedSource({ status: "indexing" });
    const all = [due, failedDue, fresh, manual, unscheduled, file, indexing];

    const first = await enqueueDueSourceResyncs({
      workspaceId: ORG_ID,
      isWorkspaceAllowed: allowAll,
    });
    expect(first.enqueued).toBe(2);

    const jobs = await jobsFor(all);
    expect(jobs.map((j) => j.sourceId).sort(byText)).toEqual(
      [due, failedDue].sort(byText),
    );
    expect(jobs.every((j) => j.status === "queued")).toBe(true);

    const [failedRow] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(eq(dataSource.id, failedDue));
    expect(failedRow?.status).toBe("pending");

    // The queued run is still active: the next tick adds nothing.
    const second = await enqueueDueSourceResyncs({
      workspaceId: ORG_ID,
      isWorkspaceAllowed: allowAll,
    });
    expect(second.enqueued).toBe(0);

    // A run that failed recently counts as this period's attempt.
    await db
      .update(ingestionJob)
      .set({ status: "failed" })
      .where(inArray(ingestionJob.sourceId, [due, failedDue]));
    const third = await enqueueDueSourceResyncs({
      workspaceId: ORG_ID,
      isWorkspaceAllowed: allowAll,
    });
    expect(third.enqueued).toBe(0);
    await db.delete(dataSource).where(inArray(dataSource.id, all));
  });

  it("queues one run when replicas tick at the same time", async () => {
    const id = await seedSource({ syncSchedule: "daily", lastSyncedAt: null });
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        enqueueDueSourceResyncs({
          workspaceId: ORG_ID,
          isWorkspaceAllowed: allowAll,
        }),
      ),
    );
    expect(results.reduce((sum, r) => sum + r.enqueued, 0)).toBe(1);
    expect(await jobsFor([id])).toHaveLength(1);
    await db.delete(dataSource).where(eq(dataSource.id, id));
  });

  it("does not queue a second run when one is queued after the scan", async () => {
    // Another replica or a manual re-sync commits a run between this tick's
    // scan and its row lock: the stale scan must not queue a duplicate.
    const id = await seedSource();
    const result = await enqueueDueSourceResyncs({
      workspaceId: ORG_ID,
      isWorkspaceAllowed: async () => {
        await db.transaction(async (other) => {
          await other.execute(sql`set local lock_timeout = '2s'`);
          await other.insert(ingestionJob).values({
            workspaceId: ORG_ID,
            sourceId: id,
            idempotencyKey: `${id}:other`,
            status: "queued",
            attempts: 0,
          });
        });
        return true;
      },
    });
    expect(result.enqueued).toBe(0);
    expect(await jobsFor([id])).toHaveLength(1);
    await db.delete(dataSource).where(eq(dataSource.id, id));
  });

  it("keeps one active job when two enqueues race past their checks", async () => {
    // Neither transaction checks for an active run: only the partial unique
    // index stands between them. The first holds its insert uncommitted while
    // the second tries, so the two overlap.
    const id = await seedSource();
    try {
      const held = deferred();
      const inserted = deferred();
      const first = db.transaction(async (tx) => {
        const job = await insertActiveSourceJob(tx, {
          workspaceId: ORG_ID,
          sourceId: id,
          idempotencyKey: `${id}:first`,
        });
        inserted.resolve();
        await held.promise;
        return job;
      });
      await inserted.promise;
      const second = db.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '5s'`);
        return insertActiveSourceJob(tx, {
          workspaceId: ORG_ID,
          sourceId: id,
          idempotencyKey: `${id}:second`,
        });
      });
      held.resolve();
      const [a, b] = await Promise.all([first, second]);
      expect(a).not.toBeNull();
      expect(b).toBeNull();
      const jobs = await jobsFor([id]);
      expect(jobs).toEqual([{ sourceId: id, status: "queued" }]);

      // The queue's enqueue answers with the run already queued.
      const queue = createPostgresJobQueue();
      const enqueued = await Promise.all(
        [1, 2].map((n) =>
          queue.enqueue({
            workspaceId: ORG_ID,
            sourceId: id,
            idempotencyKey: `${id}:queue${n}`,
          }),
        ),
      );
      expect(enqueued.map((r) => r.jobId)).toEqual([a?.id, a?.id]);
      expect(await jobsFor([id])).toHaveLength(1);
    } finally {
      await db.delete(dataSource).where(eq(dataSource.id, id));
    }
  });

  it("skips a workspace over its spend cap or plan limits", async () => {
    const id = await seedSource();
    try {
      const checked: string[] = [];
      const blocked = await enqueueDueSourceResyncs({
        workspaceId: ORG_ID,
        isWorkspaceAllowed: (workspaceId) => {
          checked.push(workspaceId);
          return Promise.resolve(false);
        },
      });
      expect(checked).toEqual([ORG_ID]);
      expect(blocked).toEqual({ enqueued: 0, skipped: 1 });
      expect(await jobsFor([id])).toHaveLength(0);

      // The default check refuses a free workspace: scheduled re-sync is
      // premium or higher, so its stored schedule gets no runs.
      const free = await enqueueDueSourceResyncs({ workspaceId: ORG_ID });
      expect(free).toEqual({ enqueued: 0, skipped: 1 });
      expect(await jobsFor([id])).toHaveLength(0);
    } finally {
      await db.delete(dataSource).where(eq(dataSource.id, id));
    }
  });

  it("does not let a refused workspace fill every batch", async () => {
    // The capped workspace's sources sort first by id and outnumber the batch.
    const capped = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        seedSource({
          id: `0000sched${RUN_ID}${i}`,
          workspaceId: CAPPED_ORG_ID,
          agentId: CAPPED_AGENT_ID,
        }),
      ),
    );
    const open = await seedSource({ id: `zzzzsched${RUN_ID}` });
    const checked: string[] = [];
    // Other workspaces' rows in a shared test database are refused too.
    const result = await enqueueDueSourceResyncs({
      batchSize: 3,
      isWorkspaceAllowed: (workspaceId) => {
        checked.push(workspaceId);
        return Promise.resolve(workspaceId === ORG_ID);
      },
    });
    expect(result.enqueued).toBe(1);
    expect(await jobsFor([open])).toHaveLength(1);
    expect(await jobsFor(capped)).toHaveLength(0);
    // Each workspace is checked once per tick.
    expect(new Set(checked).size).toBe(checked.length);
    await db
      .delete(dataSource)
      .where(inArray(dataSource.id, [...capped, open]));
  });

  it("runs as a worker loop", async () => {
    const id = await seedSource();
    const queued = await runSourceScheduleLoop({
      workspaceId: ORG_ID,
      maxIterations: 1,
      sourceScheduleDeps: { isWorkspaceAllowed: allowAll },
    });
    expect(queued).toBe(1);
    expect(await jobsFor([id])).toHaveLength(1);
    await db.delete(dataSource).where(eq(dataSource.id, id));
  });

  it("turns Salla re-sync requests into runs on every tick", async () => {
    // A synced store, never due on schedule, whose product change was
    // asked for before the worker that ran it died.
    const id = generateId();
    await db.insert(dataSource).values({
      id,
      workspaceId: ORG_ID,
      agentId: AGENT_ID,
      type: "url",
      name: "Salla store",
      status: "ready",
      contentHash: `sched_${id}`,
      syncSchedule: null,
      metadata: { integration: "salla" },
    });
    await db.insert(sallaResyncRequest).values({
      sourceId: id,
      workspaceId: ORG_ID,
      requestedAt: new Date(Date.now() - HOUR),
    });

    await runSourceScheduleLoop({
      workspaceId: ORG_ID,
      maxIterations: 1,
      sourceScheduleDeps: { isWorkspaceAllowed: allowAll },
    });
    expect(await jobsFor([id])).toEqual([{ sourceId: id, status: "queued" }]);
    expect(
      await db
        .select()
        .from(sallaResyncRequest)
        .where(eq(sallaResyncRequest.sourceId, id)),
    ).toEqual([]);
    await db.delete(dataSource).where(eq(dataSource.id, id));
  });
});

function byText(a: string | null, b: string | null): number {
  return (a ?? "").localeCompare(b ?? "");
}
