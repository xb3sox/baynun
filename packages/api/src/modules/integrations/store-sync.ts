import { createHash } from "node:crypto";

import { and, desc, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  dataSource,
  ingestionJob,
  sallaResyncRequest,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { generateId, HttpException } from "@workspace/shared/utils";

import { assertWorkspaceSpendCap } from "../abuse/service";
import { isEmbeddingLive } from "../ai/provider";
import { recordAuditEvent } from "../audit/service";
import {
  assertWorkspaceStorageQuota,
  resolveWorkspaceEntitlements,
} from "../billing/entitlements";
import { agentEmbeddingModel } from "../knowledge/indexer";
import {
  hasRoomForProductResync,
  insertActiveSourceJob,
} from "../knowledge/schedule";

import type { AuditTx } from "../audit/service";

/**
 * A store catalog (Salla #99, Zid #100) as an agent's knowledge source. One
 * source per agent and store platform; syncing again re-reads the store
 * into the same source. The worker reads it from the platform's API, and
 * the scheduler reads it again daily on plans with scheduled re-sync.
 */

/**
 * How often a new synced store is read again on plans with scheduled
 * re-sync; on the others it is re-read by hand (as a website would be).
 */
export const STORE_SYNC_SCHEDULE = "daily";

export interface StoreSyncPlatform {
  /** `metadata.integration` of the synced sources. */
  integration: string;
  /** Shown until the first reading names the source by the store. */
  placeholderName: string;
  /** Error code and message when the workspace has no connection. */
  notConnected: { code: string; message: string };
  isConnected: (workspaceId: string) => Promise<boolean>;
}

export interface QueuedStoreSync {
  jobId: string;
  sourceId: string;
  status: "queued";
}

/** The workspace's knowledge sources synced from the platform. */
export const storeSourceCondition = (
  workspaceId: string,
  integration: string,
) =>
  and(
    eq(dataSource.workspaceId, workspaceId),
    sql`${dataSource.metadata}->>'integration' = ${integration}`,
  );

async function activeJobId(sourceId: string): Promise<string | undefined> {
  const [active] = await db
    .select({ id: ingestionJob.id })
    .from(ingestionJob)
    .where(
      and(
        eq(ingestionJob.sourceId, sourceId),
        inArray(ingestionJob.status, ["queued", "processing"]),
      ),
    )
    .limit(1);
  return active?.id;
}

async function findStoreSourceId(
  workspaceId: string,
  agentId: string,
  integration: string,
): Promise<string | undefined> {
  const [source] = await db
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(
      and(
        storeSourceCondition(workspaceId, integration),
        eq(dataSource.agentId, agentId),
      ),
    )
    .limit(1);
  return source?.id;
}

/**
 * Queues a sync of the workspace's store into the agent's knowledge,
 * creating the agent's store source the first time. A sync already queued
 * or running is answered as is (a retried click never queues twice).
 */
export async function queueStoreCatalogSync(
  platform: StoreSyncPlatform,
  input: {
    workspaceId: string;
    agentId: string;
    userId: string;
    auditMeta: { ipAddress: string | null; userAgent: string | null };
  },
): Promise<QueuedStoreSync> {
  const { workspaceId, agentId } = input;
  const { integration } = platform;
  const [found] = await db
    .select({ id: agent.id })
    .from(agent)
    .where(and(eq(agent.id, agentId), eq(agent.workspaceId, workspaceId)))
    .limit(1);
  if (!found) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Agent not found",
    });
  }
  if (!(await platform.isConnected(workspaceId))) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, platform.notConnected);
  }

  const existingId = await findStoreSourceId(workspaceId, agentId, integration);
  const running = existingId ? await activeJobId(existingId) : undefined;
  if (existingId && running) {
    return { jobId: running, sourceId: existingId, status: "queued" };
  }

  if (isEmbeddingLive()) {
    await assertWorkspaceSpendCap({
      workspaceId,
      agentId,
      channel: `knowledge_${integration}`,
    });
  }
  // Fail fast with 402 if workspace storage is already at/above quota.
  await assertWorkspaceStorageQuota(workspaceId, 1);
  const { limits } = await resolveWorkspaceEntitlements(workspaceId);

  return db.transaction(async (tx) => {
    // One source-adding request per agent at a time (as the knowledge
    // routes), so parallel syncs cannot add two store sources.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`knowledge-sources:${agentId}`}))`,
    );
    const sources = await tx
      .select({
        id: dataSource.id,
        status: dataSource.status,
        contentHash: dataSource.contentHash,
        integration: sql<string | null>`${dataSource.metadata}->>'integration'`,
      })
      .from(dataSource)
      .where(
        and(
          eq(dataSource.workspaceId, workspaceId),
          eq(dataSource.agentId, agentId),
        ),
      );
    let source = sources.find((row) => row.integration === integration);
    if (!source) {
      if (sources.length >= limits.maxSourcesPerAgent) {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "knowledge.source_limit_reached",
          message: `Maximum ${limits.maxSourcesPerAgent} sources per agent for current plan`,
        });
      }
      const id = generateId();
      const contentHash = createHash("sha256")
        .update(`${workspaceId}:${id}:${integration}`)
        .digest("hex");
      const inheritedModel = await agentEmbeddingModel(workspaceId, agentId);
      await tx.insert(dataSource).values({
        id,
        workspaceId,
        agentId,
        type: "url",
        name: platform.placeholderName,
        status: "pending",
        ...(inheritedModel ? { embeddingModel: inheritedModel } : {}),
        contentHash,
        syncSchedule: limits.allowScheduledResync
          ? STORE_SYNC_SCHEDULE
          : "manual",
        metadata: { contentType: "text/markdown", integration },
      });
      source = { id, status: "pending", contentHash, integration: null };
    }

    const job = await insertActiveSourceJob(tx, {
      workspaceId,
      sourceId: source.id,
      type: "crawl",
      idempotencyKey: `${source.id}:${source.contentHash}`,
    });
    if (!job) {
      // A run committed since the check above: answer with it.
      const queuedId = await activeJobId(source.id);
      if (queuedId) {
        return { jobId: queuedId, sourceId: source.id, status: "queued" };
      }
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "knowledge.already_indexing",
        message: "Source already has an active ingestion job",
      });
    }
    // A ready source keeps serving its chunks until the new run replaces them.
    if (source.status !== "ready") {
      await tx
        .update(dataSource)
        .set({ status: "pending" })
        .where(eq(dataSource.id, source.id));
    }
    await recordAuditEvent(
      {
        workspaceId,
        actorType: "user",
        actorId: input.userId,
        action: "knowledge.job_enqueued",
        resourceType: "data_source",
        resourceId: source.id,
        ...input.auditMeta,
        diff: { jobId: job.id, integration },
      },
      tx,
    );
    return { jobId: job.id, sourceId: source.id, status: "queued" };
  });
}

/**
 * Whether a product change may ask for re-reads of the workspace's synced
 * stores (see hasRoomForProductResync). Checked on the pool before the
 * webhook's transaction opens: these checks take connections of their own,
 * and a burst of deliveries each holding one while waiting for another
 * would exhaust the pool.
 */
export async function canQueueStoreProductResync(
  workspaceId: string,
  integration: string,
): Promise<boolean> {
  const [source] = await db
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(storeSourceCondition(workspaceId, integration))
    .limit(1);
  if (!source) return false;
  return hasRoomForProductResync(workspaceId);
}

/**
 * After the store reports a product change (hidden, deleted or edited):
 * asks for a re-read of the workspace's synced stores, so the agent stops
 * offering what the store no longer sells. Only the request is written, one
 * row per source keeping the first change not read yet (the request table
 * is keyed by source, so it serves every store platform); the scheduler
 * tick turns it into a run (drainSallaResyncRequests). So a webhook never
 * reads or waits on a run's job or source rows. Runs in the webhook's
 * transaction, which holds the store's marker, once
 * `canQueueStoreProductResync` allowed it. Returns how many sources it
 * asked for.
 */
export async function requestStoreProductResync(
  tx: AuditTx,
  workspaceId: string,
  integration: string,
): Promise<number> {
  const sources = await tx
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(storeSourceCondition(workspaceId, integration));
  if (sources.length === 0) return 0;
  await tx
    .insert(sallaResyncRequest)
    .values(sources.map((source) => ({ sourceId: source.id, workspaceId })))
    .onConflictDoNothing({ target: sallaResyncRequest.sourceId });
  return sources.length;
}

/** The workspace's synced stores, one per agent, for the dashboard card. */
export async function listStoreSources(
  workspaceId: string,
  integration: string,
) {
  const rows = await db
    .select({
      id: dataSource.id,
      agentId: dataSource.agentId,
      agentName: agent.name,
      status: dataSource.status,
      lastSyncedAt: dataSource.lastSyncedAt,
      syncSchedule: dataSource.syncSchedule,
      totalChunks: dataSource.totalChunks,
      productsCount: sql<
        string | null
      >`${dataSource.metadata}->>'productsCount'`,
    })
    .from(dataSource)
    .innerJoin(
      agent,
      and(eq(agent.id, dataSource.agentId), eq(agent.workspaceId, workspaceId)),
    )
    .where(storeSourceCondition(workspaceId, integration))
    .orderBy(desc(dataSource.createdAt));
  const jobs = rows.length
    ? await db
        .select({
          sourceId: ingestionJob.sourceId,
          status: ingestionJob.status,
        })
        .from(ingestionJob)
        .where(
          and(
            eq(ingestionJob.workspaceId, workspaceId),
            inArray(
              ingestionJob.sourceId,
              rows.map((row) => row.id),
            ),
            inArray(ingestionJob.status, ["queued", "processing"]),
          ),
        )
    : [];
  const syncing = new Set(jobs.map((job) => job.sourceId));
  return rows.map(({ productsCount, ...row }) => ({
    ...row,
    productsCount: productsCount === null ? null : Number(productsCount),
    isSyncing: syncing.has(row.id),
  }));
}

/**
 * Removes the workspace's sources synced from the platform (chunks, jobs
 * and re-sync requests cascade). The sources' jobs are locked before the
 * sources, the order a sync's writes take them in, so a sync writing its
 * result is waited for instead of deadlocking (its later writes find no
 * job and are dropped). Synced sources have no stored files.
 */
export async function deleteStoreSources(
  tx: AuditTx,
  workspaceId: string,
  integration: string,
): Promise<number> {
  const synced = tx
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(storeSourceCondition(workspaceId, integration));
  await tx
    .select({ id: ingestionJob.id })
    .from(ingestionJob)
    .where(
      and(
        eq(ingestionJob.workspaceId, workspaceId),
        inArray(ingestionJob.sourceId, synced),
      ),
    )
    .orderBy(ingestionJob.id)
    .for("update");
  await tx
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(storeSourceCondition(workspaceId, integration))
    .orderBy(dataSource.id)
    .for("update");
  const sources = await tx
    .delete(dataSource)
    .where(storeSourceCondition(workspaceId, integration))
    .returning({ id: dataSource.id });
  return sources.length;
}
