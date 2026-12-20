import { Hono } from "hono";
import { createHash } from "node:crypto";
import * as z from "zod";

import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  lt,
  or,
  sql,
} from "@workspace/db";
import { dataSource, documentChunk, ingestionJob } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  HttpStatusCode,
  KNOWLEDGE_MAX_FILE_BYTES,
  KNOWLEDGE_MAX_INLINE_CHARS,
  KNOWLEDGE_MAX_NAME_CHARS,
  KNOWLEDGE_UPLOAD_TYPES,
  KNOWLEDGE_XLSX_CONTENT_TYPE,
} from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { generateId, HttpException } from "@workspace/shared/utils";
import { getDeleteUrl, getUploadUrl } from "@workspace/storage/server";

import {
  enforceAuth,
  enforceVerifiedUserOnWrites,
  enforceMembership,
  enforceOrganizationPermission,
  validate,
} from "../../middleware";
import { assertWorkspaceSpendCap } from "../abuse/service";
import { isEmbeddingLive } from "../ai/provider";
import { extractRequestAuditMeta, recordAuditEvent } from "../audit/service";
import {
  assertWorkspaceCanScheduleResync,
  assertWorkspaceStorageQuota,
  resolveWorkspaceEntitlements,
} from "../billing/entitlements";
import { assertAgentInWorkspace } from "../chat/service";
import { hasChunkContextMark, isChunkContextEnabled } from "./chunker";
import { canonicalizeUrl, resolveCrawlSeed } from "./crawler";
import { assertEmbeddingMigrationTarget } from "./embedding-migration";
import { publicFailureReason } from "./failure-reason";
import { checkKnowledgeHealth, HEALTH_MAX_CHUNKS } from "./health";
import {
  isPublishableSource,
  publishSourceInputSchema,
  setSourcePublished,
} from "./help-center";
import { agentEmbeddingModel, isRemoteSource } from "./indexer";
import { parseQaChunkContent } from "./parser";
import { insertActiveSourceJob, nextSyncAt } from "./schedule";

import type { AuditTx } from "../audit/service";
import type { InlineJobPayload } from "./indexer";
import type { SelectDataSource } from "@workspace/db/schema";

const supportedUploadContentTypes = z.enum(KNOWLEDGE_UPLOAD_TYPES);

const uploadUrlInputSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: supportedUploadContentTypes,
  sizeBytes: z.number().int().positive().max(KNOWLEDGE_MAX_FILE_BYTES),
});

const syncScheduleValueSchema = z.enum(["manual", "hourly", "daily", "weekly"]);

export const inlineSourceInputSchema = z.object({
  name: z.string().trim().min(1).max(KNOWLEDGE_MAX_NAME_CHARS),
  type: z.enum(["text", "qa", "file"]).default("text"),
  contentType: z
    .enum([
      "text/plain",
      "text/markdown",
      "text/csv",
      "application/json",
      "application/x-qa+json",
    ])
    .default("text/plain"),
  content: z.string().trim().min(1).max(KNOWLEDGE_MAX_INLINE_CHARS),
  sourceId: z.string().min(1).max(128).optional(),
  syncSchedule: syncScheduleValueSchema.optional(),
});

/** Hourly, daily or weekly (not manual) re-sync: premium or higher only. */
async function assertScheduleAllowed(
  workspaceId: string,
  syncSchedule: z.infer<typeof syncScheduleValueSchema> | null | undefined,
) {
  if (syncSchedule && syncSchedule !== "manual") {
    await assertWorkspaceCanScheduleResync(workspaceId);
  }
}

const updateScheduleInputSchema = z.object({
  syncSchedule: syncScheduleValueSchema.nullable(),
});

const resyncSourceInputSchema = z.object({
  content: z.string().trim().min(1).max(500_000).optional(),
  purged: z.boolean().optional(),
});

const crawlSourceInputSchema = z.object({
  url: z.string().trim().url().max(2048),
  maxDepth: z.number().int().min(0).max(2).default(2),
  maxPages: z.number().int().min(1).max(50).default(50),
  syncSchedule: syncScheduleValueSchema.optional(),
});

const migrateEmbeddingsInputSchema = z.object({
  targetModel: z.string().trim().min(1).max(100),
  targetDimensions: z.number().int().positive().max(8192),
});

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** A key-safe name: no "/" and no ".." (the storage path schema refuses it). */
function sanitizeFilename(filename: string): string {
  return filename
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/\.{2,}/g, ".")
    .slice(0, 120);
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * A source as the dashboard reads it: every column but the kept article
 * text (up to the inline limit per source), plus whether it is kept.
 */
function listedSourceColumns() {
  const { articleBody, ...columns } = getTableColumns(dataSource);
  return {
    ...columns,
    hasArticleBody: sql<boolean>`${articleBody} is not null`,
  };
}

/**
 * New text for a pasted article replaces its kept copy (#520), with the
 * run that re-indexes it. Other source types keep none.
 */
async function keepArticleBody(
  tx: Transaction,
  source: { workspaceId: string; sourceId: string },
  content: string,
): Promise<void> {
  await tx
    .update(dataSource)
    .set({ articleBody: content })
    .where(
      and(
        eq(dataSource.id, source.sourceId),
        eq(dataSource.workspaceId, source.workspaceId),
        eq(dataSource.type, "text"),
      ),
    );
}

/**
 * A ready source whose latest run failed, and that nothing has changed since
 * (a purge, an edit, any write): it still serves its previous reading, and
 * the person should know. A failed run of a ready source never writes the
 * source row, so any later write moves updatedAt past the run's end. A source
 * with no chunks serves nothing, so it is never flagged (the warning says the
 * agent still answers from the previous reading).
 */
export function isRefreshFailed(
  source: { status: string; updatedAt: Date; totalChunks: number },
  job: { status: string; completedAt: Date | null } | undefined,
): boolean {
  return (
    source.status === "ready" &&
    source.totalChunks > 0 &&
    job?.status === "failed" &&
    job.completedAt !== null &&
    job.completedAt.getTime() >= source.updatedAt.getTime()
  );
}

/** The reason each failed source failed, read from its latest failed job. */
async function lastFailureReasons(
  workspaceId: string,
  sources: readonly Pick<SelectDataSource, "id" | "status">[],
): Promise<Map<string, string>> {
  const failedIds = sources
    .filter((source) => source.status === "failed")
    .map((source) => source.id);
  const lastErrors = new Map<string, string>();
  if (failedIds.length === 0) return lastErrors;
  const failedJobs = await db
    .select({
      sourceId: ingestionJob.sourceId,
      errorMessage: ingestionJob.errorMessage,
    })
    .from(ingestionJob)
    .where(
      and(
        eq(ingestionJob.workspaceId, workspaceId),
        inArray(ingestionJob.sourceId, failedIds),
        eq(ingestionJob.status, "failed"),
      ),
    )
    .orderBy(desc(ingestionJob.createdAt));
  for (const job of failedJobs) {
    const reason = publicFailureReason(job.errorMessage);
    if (reason && job.sourceId && !lastErrors.has(job.sourceId)) {
      lastErrors.set(job.sourceId, reason);
    }
  }
  return lastErrors;
}

/**
 * Queues the source for the worker: crawling, parsing and embedding never run
 * inside the request. The source row is locked so two requests cannot both
 * queue it. A ready source keeps serving its chunks until the new run
 * replaces them; any other shows as pending until the worker picks it up.
 */
async function queueSourceIngestion(
  tx: Transaction,
  input: {
    workspaceId: string;
    agentId: string;
    sourceId: string;
    metadataPatch?: Record<string, unknown>;
    syncSchedule?: "manual" | "hourly" | "daily" | "weekly";
    /** Answer with the run already queued or running instead of 409. */
    joinActive?: boolean;
    /** Text for the worker to index instead of re-reading the source. */
    inline?: InlineJobPayload;
  },
): Promise<{ jobId: string; sourceId: string; joined: boolean }> {
  const [source] = await tx
    .select()
    .from(dataSource)
    .where(
      and(
        eq(dataSource.id, input.sourceId),
        eq(dataSource.workspaceId, input.workspaceId),
        eq(dataSource.agentId, input.agentId),
      ),
    )
    .for("update");

  if (!source) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Source not found",
    });
  }

  const [activeJob] = await tx
    .select({ id: ingestionJob.id })
    .from(ingestionJob)
    .where(
      and(
        eq(ingestionJob.sourceId, source.id),
        inArray(ingestionJob.status, ["queued", "processing"]),
      ),
    )
    .limit(1);

  if (activeJob && input.joinActive) {
    return { jobId: activeJob.id, sourceId: source.id, joined: true };
  }
  if (source.status === "indexing" || activeJob) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "knowledge.already_indexing",
      message: "Source already has an active ingestion job",
    });
  }

  const job = await insertActiveSourceJob(tx, {
    workspaceId: input.workspaceId,
    sourceId: source.id,
    type: input.inline ? "inline" : isRemoteSource(source) ? "crawl" : "file",
    payload: input.inline ? { ...input.inline } : null,
    // The content it reads: the text's hash, or the source's current one.
    idempotencyKey: `${source.id}:${
      input.inline ? sha256(input.inline.content) : source.contentHash
    }`,
  });
  if (!job) {
    // A run committed since the check above; the one-active-job index kept
    // this insert out, so the source is already queued.
    const queuedId = await activeJobId(source.id);
    if (queuedId && input.joinActive) {
      return { jobId: queuedId, sourceId: source.id, joined: true };
    }
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "knowledge.already_indexing",
      message: "Source already has an active ingestion job",
    });
  }

  await tx
    .update(dataSource)
    .set({
      status: source.status === "ready" ? "ready" : "pending",
      ...(input.metadataPatch
        ? { metadata: { ...source.metadata, ...input.metadataPatch } }
        : {}),
      ...(input.syncSchedule ? { syncSchedule: input.syncSchedule } : {}),
    })
    .where(eq(dataSource.id, source.id));

  return { jobId: job.id, sourceId: source.id, joined: false };
}

/** The run queued or running for a source, if any. */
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

/** Queues an existing file or website source for the worker. */
async function queueExistingSource(input: {
  workspaceId: string;
  agentId: string;
  sourceId: string;
  userId: string;
  auditMeta: ReturnType<typeof extractRequestAuditMeta>;
  /** Answer with the run already queued or running, before any new-work check. */
  joinActive?: boolean;
  /** Spend cap checked only when a new (billable) run is queued. */
  spendCapChannel?: string;
}) {
  const [source] = await db
    .select()
    .from(dataSource)
    .where(
      and(
        eq(dataSource.id, input.sourceId),
        eq(dataSource.workspaceId, input.workspaceId),
        eq(dataSource.agentId, input.agentId),
      ),
    )
    .limit(1);

  if (!source) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Source not found",
    });
  }

  // A retried request waits on the run it already started: nothing that only
  // guards new work (spend cap) may turn it away.
  const running = input.joinActive ? await activeJobId(source.id) : undefined;
  if (running) {
    return { jobId: running, sourceId: source.id, status: "queued" as const };
  }

  if (input.spendCapChannel && isEmbeddingLive()) {
    await assertWorkspaceSpendCap({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      channel: input.spendCapChannel,
    });
  }

  // Text and Q&A are only kept as chunks: the worker has nothing to re-read.
  if (!source.storagePath && !isRemoteSource(source)) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "knowledge.resync_content_required",
      message: "Content or storage path is required to resync",
    });
  }

  const queued = await db.transaction(async (tx) => {
    const result = await queueSourceIngestion(tx, {
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      sourceId: source.id,
      joinActive: input.joinActive,
    });
    if (!result.joined) {
      await recordAuditEvent(
        {
          workspaceId: input.workspaceId,
          actorType: "user",
          actorId: input.userId,
          action: "knowledge.job_enqueued",
          resourceType: "data_source",
          resourceId: source.id,
          ...input.auditMeta,
          diff: { jobId: result.jobId },
        },
        tx,
      );
    }
    return result;
  });

  return {
    jobId: queued.jobId,
    sourceId: queued.sourceId,
    status: "queued" as const,
  };
}

export interface EnqueueInlineSourceInput {
  workspaceId: string;
  agentId: string;
  /** Who asked: a dashboard user, or an API key (recorded as "system"). */
  actor: { type: "user" | "system"; id: string };
  auditMeta: { ipAddress: string | null; userAgent: string | null };
  body: z.output<typeof inlineSourceInputSchema>;
  /** Kept on a new source's metadata, e.g. the connector it came from. */
  extraMetadata?: Record<string, unknown>;
  /**
   * Runs first in the transaction that adds the source, e.g. a connector
   * checking it is still connected under its connection lock.
   */
  guard?: (tx: AuditTx) => Promise<void>;
}

/**
 * Adds (or replaces the text of) a pasted source and queues its reading.
 * Shared by the dashboard route and the MCP server (#591).
 */
export async function enqueueInlineSource(
  input: EnqueueInlineSourceInput,
): Promise<{ jobId: string; sourceId: string }> {
  const { workspaceId, agentId, body } = input;

  await assertAgentInWorkspace(workspaceId, agentId);
  await assertScheduleAllowed(workspaceId, body.syncSchedule);
  if (isEmbeddingLive()) {
    await assertWorkspaceSpendCap({
      workspaceId,
      agentId,
      channel: "knowledge_inline",
    });
  }

  const { limits } = await resolveWorkspaceEntitlements(workspaceId);
  const newBytes = Buffer.byteLength(body.content, "utf8");
  if (!body.sourceId) {
    await assertWorkspaceStorageQuota(workspaceId, newBytes);
  } else {
    const [existingMeta] = await db
      .select({ metadata: dataSource.metadata })
      .from(dataSource)
      .where(
        and(
          eq(dataSource.id, body.sourceId),
          eq(dataSource.workspaceId, workspaceId),
          eq(dataSource.agentId, agentId),
        ),
      )
      .limit(1);
    const prevBytes =
      typeof existingMeta?.metadata?.sizeBytes === "number"
        ? existingMeta.metadata.sizeBytes
        : 0;
    const deltaBytes = Math.max(0, newBytes - prevBytes);
    if (deltaBytes > 0) {
      await assertWorkspaceStorageQuota(workspaceId, deltaBytes);
    }
  }

  // The text travels in the job; the worker parses and embeds it.
  return db.transaction(async (tx) => {
    await input.guard?.(tx);
    let sourceId = body.sourceId;
    if (!sourceId) {
      // One source-adding request per agent at a time, so parallel
      // requests cannot both pass the source limit.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`knowledge-sources:${agentId}`}))`,
      );
      const existingSources = await tx
        .select({ id: dataSource.id })
        .from(dataSource)
        .where(
          and(
            eq(dataSource.workspaceId, workspaceId),
            eq(dataSource.agentId, agentId),
          ),
        );
      if (existingSources.length >= limits.maxSourcesPerAgent) {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "knowledge.source_limit_reached",
          message: `Maximum ${limits.maxSourcesPerAgent} sources per agent for current plan`,
        });
      }
      sourceId = generateId();
      const inheritedModel = await agentEmbeddingModel(workspaceId, agentId);
      await tx.insert(dataSource).values({
        id: sourceId,
        workspaceId,
        agentId,
        type: body.type,
        name: body.name,
        status: "pending",
        ...(inheritedModel ? { embeddingModel: inheritedModel } : {}),
        contentHash: sha256(
          `${workspaceId}:${sourceId}:${sha256(body.content)}`,
        ),
        syncSchedule: body.syncSchedule,
        // A pasted article is kept as written for the help center.
        articleBody: body.type === "text" ? body.content : null,
        // Counted against storage while the job waits.
        metadata: {
          ...input.extraMetadata,
          contentType: body.contentType,
          sizeBytes: newBytes,
          inline: true,
        },
      });
    }
    const result = await queueSourceIngestion(tx, {
      workspaceId,
      agentId,
      sourceId,
      syncSchedule: body.syncSchedule,
      inline: {
        content: body.content,
        name: body.name,
        type: body.type,
        contentType: body.contentType,
      },
    });
    if (body.sourceId && body.type === "text") {
      await keepArticleBody(
        tx,
        { workspaceId, sourceId: result.sourceId },
        body.content,
      );
    }
    await recordAuditEvent(
      {
        workspaceId,
        actorType: input.actor.type,
        actorId: input.actor.id,
        action: "knowledge.job_enqueued",
        resourceType: "data_source",
        resourceId: result.sourceId,
        ...input.auditMeta,
        diff: { jobId: result.jobId },
      },
      tx,
    );
    return { jobId: result.jobId, sourceId: result.sourceId };
  });
}

export const knowledgeRouter = new Hono()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get(
    "/",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      await assertAgentInWorkspace(workspaceId, agentId);

      // A ready source being read again keeps status "ready" while the new
      // run is queued, and after it fails: latestJob says how that run is
      // going (or how it ended). Jobs are read before sources: a job seen
      // completed was committed with its source, so the source read after it
      // is never older.
      const latestJobs = await db
        .selectDistinctOn([ingestionJob.sourceId], {
          sourceId: ingestionJob.sourceId,
          status: ingestionJob.status,
          errorMessage: ingestionJob.errorMessage,
          completedAt: ingestionJob.completedAt,
          createdAt: ingestionJob.createdAt,
        })
        .from(ingestionJob)
        .innerJoin(dataSource, eq(dataSource.id, ingestionJob.sourceId))
        .where(
          and(
            eq(ingestionJob.workspaceId, workspaceId),
            eq(dataSource.agentId, agentId),
          ),
        )
        .orderBy(ingestionJob.sourceId, desc(ingestionJob.createdAt));

      const sources = await db
        .select(listedSourceColumns())
        .from(dataSource)
        .where(
          and(
            eq(dataSource.workspaceId, workspaceId),
            eq(dataSource.agentId, agentId),
          ),
        )
        .orderBy(desc(dataSource.createdAt));

      // The reason a source failed lives on its latest failed job. It is only
      // read for failed sources, so a healthy list costs no extra query.
      const lastErrors = await lastFailureReasons(workspaceId, sources);
      const latest = new Map(latestJobs.map((job) => [job.sourceId, job]));
      // A plan without scheduled re-sync keeps its stored schedule but gets
      // no runs, so no next refresh is shown.
      const { limits } = await resolveWorkspaceEntitlements(workspaceId);

      return c.json({
        sources: sources.map((source) => {
          const job = latest.get(source.id);
          return {
            ...source,
            lastError: lastErrors.get(source.id) ?? null,
            // Can be shown in the workspace help center (#520).
            publishable: isPublishableSource(source),
            latestJob: job
              ? {
                  status: job.status,
                  error:
                    job.status === "failed"
                      ? publicFailureReason(job.errorMessage)
                      : null,
                }
              : null,
            refreshFailed: isRefreshFailed(source, job),
            nextSyncAt: limits.allowScheduledResync
              ? nextSyncAt(source, job?.createdAt)
              : null,
          };
        }),
      });
    },
  )
  .get(
    "/health",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      await assertAgentInWorkspace(workspaceId, agentId);

      // Only ready sources hold the text the agent answers from; a failed
      // one already says why on its lastError.
      const sources = await db
        .select({
          id: dataSource.id,
          name: dataSource.name,
          type: dataSource.type,
        })
        .from(dataSource)
        .where(
          and(
            eq(dataSource.workspaceId, workspaceId),
            eq(dataSource.agentId, agentId),
            eq(dataSource.status, "ready"),
          ),
        )
        .orderBy(desc(dataSource.createdAt));

      const chunks = sources.length
        ? await db
            .select({
              sourceId: documentChunk.sourceId,
              content: documentChunk.content,
            })
            .from(documentChunk)
            .where(
              and(
                eq(documentChunk.workspaceId, workspaceId),
                inArray(
                  documentChunk.sourceId,
                  sources.map((source) => source.id),
                ),
                // Only each source's start is checked: a bounded read.
                lt(documentChunk.chunkIndex, HEALTH_MAX_CHUNKS),
              ),
            )
            .orderBy(asc(documentChunk.sourceId), asc(documentChunk.chunkIndex))
        : [];
      const chunksBySource = new Map<string, string[]>();
      for (const chunk of chunks) {
        const list = chunksBySource.get(chunk.sourceId) ?? [];
        list.push(chunk.content);
        chunksBySource.set(chunk.sourceId, list);
      }

      return c.json({
        sources: checkKnowledgeHealth(
          sources.map((source) => ({
            ...source,
            chunks: chunksBySource.get(source.id) ?? [],
          })),
        ),
      });
    },
  )
  .get(
    "/:sourceId",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    validate("query", z.object({ jobId: z.string().optional() })),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const sourceId = c.req.param("sourceId") ?? "";
      // A caller waiting on the run it queued names that job; otherwise the
      // latest job is returned.
      const { jobId } = c.req.valid("query");
      await assertAgentInWorkspace(workspaceId, agentId);

      // The job is read before the source: a job seen completed was committed
      // together with its source, so the source read after it is never older.
      const [job] = await db
        .select({
          id: ingestionJob.id,
          status: ingestionJob.status,
          errorMessage: ingestionJob.errorMessage,
        })
        .from(ingestionJob)
        .innerJoin(dataSource, eq(dataSource.id, ingestionJob.sourceId))
        .where(
          and(
            eq(ingestionJob.workspaceId, workspaceId),
            eq(ingestionJob.sourceId, sourceId),
            eq(dataSource.agentId, agentId),
            jobId ? eq(ingestionJob.id, jobId) : undefined,
          ),
        )
        .orderBy(desc(ingestionJob.createdAt))
        .limit(1);

      const [source] = await db
        .select(listedSourceColumns())
        .from(dataSource)
        .where(
          and(
            eq(dataSource.id, sourceId),
            eq(dataSource.workspaceId, workspaceId),
            eq(dataSource.agentId, agentId),
          ),
        )
        .limit(1);

      if (!source) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Source not found",
        });
      }

      // A newer run of the same source has started since the asked-for job:
      // the source may show that run's reading, not this job's result. Read
      // after the source, so a run that changed the source read above is
      // always seen here.
      const [latest] =
        jobId && job
          ? await db
              .select({ id: ingestionJob.id })
              .from(ingestionJob)
              .where(
                and(
                  eq(ingestionJob.workspaceId, workspaceId),
                  eq(ingestionJob.sourceId, sourceId),
                ),
              )
              .orderBy(desc(ingestionJob.createdAt))
              .limit(1)
          : [];
      const superseded = Boolean(job && latest && latest.id !== job.id);

      const lastErrors = await lastFailureReasons(workspaceId, [source]);
      return c.json({
        source: {
          ...source,
          lastError: lastErrors.get(source.id) ?? null,
          publishable: isPublishableSource(source),
        },
        job: job
          ? {
              id: job.id,
              status: job.status,
              error:
                job.status === "failed"
                  ? publicFailureReason(job.errorMessage)
                  : null,
            }
          : null,
        superseded,
      });
    },
  )
  .get(
    "/:sourceId/qa",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const sourceId = c.req.param("sourceId") ?? "";
      await assertAgentInWorkspace(workspaceId, agentId);

      const [source] = await db
        .select({ id: dataSource.id, type: dataSource.type })
        .from(dataSource)
        .where(
          and(
            eq(dataSource.id, sourceId),
            eq(dataSource.workspaceId, workspaceId),
            eq(dataSource.agentId, agentId),
          ),
        )
        .limit(1);

      if (source?.type !== "qa") {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Source not found",
        });
      }

      // A Q&A set is kept only as its chunks, one pair each, in order.
      const chunks = await db
        .select({ content: documentChunk.content })
        .from(documentChunk)
        .where(
          and(
            eq(documentChunk.workspaceId, workspaceId),
            eq(documentChunk.sourceId, source.id),
          ),
        )
        .orderBy(asc(documentChunk.chunkIndex));

      const pairs = chunks.flatMap((chunk) => {
        const pair = parseQaChunkContent(chunk.content);
        return pair ? [pair] : [];
      });
      return c.json({ pairs });
    },
  )
  .post(
    "/upload-url",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { knowledge: ["create"] },
      })(c, next),
    validate("json", uploadUrlInputSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const { filename, contentType, sizeBytes } = c.req.valid("json");

      await assertAgentInWorkspace(workspaceId, agentId);

      const [{ limits }, existingSources] = await Promise.all([
        resolveWorkspaceEntitlements(workspaceId),
        db
          .select({ id: dataSource.id })
          .from(dataSource)
          .where(
            and(
              eq(dataSource.workspaceId, workspaceId),
              eq(dataSource.agentId, agentId),
            ),
          ),
      ]);

      if (existingSources.length >= limits.maxSourcesPerAgent) {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "knowledge.source_limit_reached",
          message: `Maximum ${limits.maxSourcesPerAgent} sources per agent for current plan`,
        });
      }

      await assertWorkspaceStorageQuota(workspaceId, sizeBytes);

      const sourceId = generateId();
      const safeName = sanitizeFilename(filename);
      const storagePath = `${workspaceId}/sources/${agentId}/${sourceId}-${safeName}`;
      const placeholderHash = createHash("sha256")
        .update(`${workspaceId}:${sourceId}:${safeName}:${sizeBytes}`)
        .digest("hex");

      // Under the agent's source lock, so an embedding migration's swap
      // cannot run between reading the model and saving the source.
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`knowledge-sources:${agentId}`}))`,
        );
        const inheritedModel = await agentEmbeddingModel(workspaceId, agentId);
        await tx.insert(dataSource).values({
          id: sourceId,
          workspaceId,
          agentId,
          type: "file",
          name: filename,
          status: "pending",
          ...(inheritedModel ? { embeddingModel: inheritedModel } : {}),
          storagePath,
          contentHash: placeholderHash,
          metadata: { sizeBytes, contentType },
        });
      });

      try {
        const { url: uploadUrl } = await getUploadUrl({
          path: storagePath,
          contentType,
          contentLength: sizeBytes,
        });

        logger.info(
          { workspaceId, agentId, sourceId, action: "source.upload_initiated" },
          "Knowledge upload URL generated",
        );

        return c.json({ sourceId, uploadUrl, storagePath }, 201);
      } catch (error) {
        await db.delete(dataSource).where(eq(dataSource.id, sourceId));
        throw error;
      }
    },
  )
  .post(
    "/inline",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { knowledge: ["create"] },
      })(c, next),
    validate("json", inlineSourceInputSchema),
    async (c) => {
      const queued = await enqueueInlineSource({
        workspaceId: c.req.param("id") ?? "",
        agentId: c.req.param("agentId") ?? "",
        actor: { type: "user", id: c.var.user.id },
        auditMeta: extractRequestAuditMeta(c),
        body: c.req.valid("json"),
      });

      return c.json(
        {
          jobId: queued.jobId,
          sourceId: queued.sourceId,
          status: "queued" as const,
        },
        202,
      );
    },
  )
  .post(
    "/crawl",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { knowledge: ["create"] },
      })(c, next),
    validate("json", crawlSourceInputSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      await assertAgentInWorkspace(workspaceId, agentId);
      await assertScheduleAllowed(workspaceId, body.syncSchedule);

      // The same site asked for again while it is being read answers with
      // that reading, before any check that only guards new work (a retried
      // request must get its run back, not a 402).
      const requestedSeed = canonicalizeUrl(body.url);
      const [sameSite] = await db
        .select({ id: dataSource.id })
        .from(dataSource)
        .where(
          and(
            eq(dataSource.workspaceId, workspaceId),
            eq(dataSource.agentId, agentId),
            sql`${dataSource.metadata}->>'seedUrl' = ${requestedSeed}`,
          ),
        )
        .limit(1);
      const running = sameSite ? await activeJobId(sameSite.id) : undefined;
      if (sameSite && running) {
        return c.json(
          { jobId: running, sourceId: sameSite.id, status: "queued" as const },
          202,
        );
      }

      if (isEmbeddingLive()) {
        await assertWorkspaceSpendCap({
          workspaceId,
          agentId,
          channel: "knowledge_crawl",
        });
      }

      // Fail fast with 402 if workspace storage is already at/above quota.
      await assertWorkspaceStorageQuota(workspaceId, 1);

      // Blocked or unknown addresses are refused now; the worker reads the
      // site (and checks every page again) after this request has answered.
      const seed = await resolveCrawlSeed(body.url);

      const { limits } = await resolveWorkspaceEntitlements(workspaceId);
      const crawlMetadata = {
        seedUrl: seed.seedUrl,
        // The crawler canonicalizes what it fetches; it gets the address as
        // asked for, like a crawl run inside the request did.
        requestUrl: body.url,
        origin: seed.origin,
        maxDepth: body.maxDepth,
        // What was asked for; the worker caps it with the plan's page limit
        // at the time it reads (a plan can change while the job waits).
        maxPages: body.maxPages,
      };

      const queued = await db.transaction(async (tx) => {
        // One source-adding request per agent at a time, so parallel requests
        // cannot both pass the source limit or add the same site twice.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`knowledge-sources:${agentId}`}))`,
        );
        const existingSources = await tx
          .select({
            id: dataSource.id,
            seedUrl: sql<string | null>`${dataSource.metadata}->>'seedUrl'`,
          })
          .from(dataSource)
          .where(
            and(
              eq(dataSource.workspaceId, workspaceId),
              eq(dataSource.agentId, agentId),
            ),
          );

        // Reading the same site again refreshes its source instead of adding
        // a second copy (a failed reading stays listed until it is retried).
        let sourceId = existingSources.find(
          (source) => source.seedUrl === seed.seedUrl,
        )?.id;
        if (!sourceId) {
          if (existingSources.length >= limits.maxSourcesPerAgent) {
            throw new HttpException(HttpStatusCode.BAD_REQUEST, {
              code: "knowledge.source_limit_reached",
              message: `Maximum ${limits.maxSourcesPerAgent} sources per agent for current plan`,
            });
          }
          sourceId = generateId();
          const inheritedModel = await agentEmbeddingModel(
            workspaceId,
            agentId,
          );
          await tx.insert(dataSource).values({
            id: sourceId,
            workspaceId,
            agentId,
            type: "url",
            name: seed.seedUrl.slice(0, 255),
            status: "pending",
            ...(inheritedModel ? { embeddingModel: inheritedModel } : {}),
            contentHash: createHash("sha256")
              .update(`${workspaceId}:${sourceId}:${seed.seedUrl}`)
              .digest("hex"),
            metadata: { contentType: "text/markdown", ...crawlMetadata },
          });
        }
        const result = await queueSourceIngestion(tx, {
          workspaceId,
          agentId,
          sourceId,
          metadataPatch: crawlMetadata,
          syncSchedule: body.syncSchedule,
          // A run that started meanwhile (another request) is joined too.
          joinActive: true,
        });
        if (!result.joined) {
          await recordAuditEvent(
            {
              workspaceId,
              actorType: "user",
              actorId: userId,
              action: "knowledge.job_enqueued",
              resourceType: "data_source",
              resourceId: result.sourceId,
              ...extractRequestAuditMeta(c),
              diff: { jobId: result.jobId, seedUrl: seed.seedUrl },
            },
            tx,
          );
        }
        return result;
      });

      return c.json(
        {
          jobId: queued.jobId,
          sourceId: queued.sourceId,
          status: "queued" as const,
        },
        202,
      );
    },
  )
  .post(
    "/migrate-embeddings",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { knowledge: ["sync"] },
      })(c, next),
    validate("json", migrateEmbeddingsInputSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      await assertAgentInWorkspace(workspaceId, agentId);
      // A target retrieval could not query with is refused now (422).
      assertEmbeddingMigrationTarget(body);
      if (isEmbeddingLive()) {
        await assertWorkspaceSpendCap({
          workspaceId,
          agentId,
          channel: "knowledge_migrate",
        });
      }

      const jobId = await db.transaction(async (tx) => {
        // One migration per agent: a repeat joins the one queued or running.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`knowledge-migrate:${agentId}`}))`,
        );
        const [active] = await tx
          .select({ id: ingestionJob.id, payload: ingestionJob.payload })
          .from(ingestionJob)
          .where(
            and(
              eq(ingestionJob.workspaceId, workspaceId),
              eq(ingestionJob.agentId, agentId),
              eq(ingestionJob.type, "migrate"),
              inArray(ingestionJob.status, ["queued", "processing"]),
            ),
          )
          .limit(1);
        if (active) {
          if (
            active.payload?.targetModel !== body.targetModel ||
            active.payload.targetDimensions !== body.targetDimensions
          ) {
            throw new HttpException(HttpStatusCode.CONFLICT, {
              code: "knowledge.migration_in_progress",
              message: "Another embedding migration is already running",
            });
          }
          return active.id;
        }

        const [job] = await tx
          .insert(ingestionJob)
          .values({
            workspaceId,
            agentId,
            type: "migrate",
            payload: {
              targetModel: body.targetModel,
              targetDimensions: body.targetDimensions,
              actorUserId: userId,
            },
            idempotencyKey: `migrate:${agentId}:${body.targetModel}:${body.targetDimensions}`,
            status: "queued",
            attempts: 0,
          })
          .returning({ id: ingestionJob.id });
        if (!job) throw new Error("Migration job was not created");

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "knowledge.job_enqueued",
            resourceType: "agent",
            resourceId: agentId,
            ...extractRequestAuditMeta(c),
            diff: {
              jobId: job.id,
              targetModel: body.targetModel,
              targetDimensions: body.targetDimensions,
            },
          },
          tx,
        );
        return job.id;
      });

      return c.json({ jobId, status: "queued" as const }, 202);
    },
  )
  .get(
    "/jobs/:jobId",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const jobId = c.req.param("jobId") ?? "";
      await assertAgentInWorkspace(workspaceId, agentId);

      // An agent-wide job names the agent; a source job, its source.
      const [job] = await db
        .select({
          id: ingestionJob.id,
          type: ingestionJob.type,
          sourceId: ingestionJob.sourceId,
          status: ingestionJob.status,
          errorMessage: ingestionJob.errorMessage,
        })
        .from(ingestionJob)
        .leftJoin(dataSource, eq(dataSource.id, ingestionJob.sourceId))
        .where(
          and(
            eq(ingestionJob.id, jobId),
            eq(ingestionJob.workspaceId, workspaceId),
            or(
              eq(ingestionJob.agentId, agentId),
              eq(dataSource.agentId, agentId),
            ),
          ),
        )
        .limit(1);

      if (!job) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Job not found",
        });
      }

      return c.json({
        job: {
          id: job.id,
          type: job.type,
          sourceId: job.sourceId,
          status: job.status,
          error:
            job.status === "failed"
              ? publicFailureReason(job.errorMessage)
              : null,
        },
      });
    },
  )
  .post(
    "/:sourceId/enqueue",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { knowledge: ["create"] },
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const sourceId = c.req.param("sourceId") ?? "";
      const userId = c.var.user.id;

      await assertAgentInWorkspace(workspaceId, agentId);

      return c.json(
        await queueExistingSource({
          workspaceId,
          agentId,
          sourceId,
          userId,
          auditMeta: extractRequestAuditMeta(c),
          spendCapChannel: "knowledge_process",
        }),
        202,
      );
    },
  )
  .patch(
    "/:sourceId/schedule",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { knowledge: ["sync"] },
      })(c, next),
    validate("json", updateScheduleInputSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const sourceId = c.req.param("sourceId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      await assertAgentInWorkspace(workspaceId, agentId);
      await assertScheduleAllowed(workspaceId, body.syncSchedule);

      const [existing] = await db
        .select()
        .from(dataSource)
        .where(
          and(
            eq(dataSource.id, sourceId),
            eq(dataSource.workspaceId, workspaceId),
            eq(dataSource.agentId, agentId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Source not found",
        });
      }

      const [updated] = await db.transaction(async (tx) => {
        const rows = await tx
          .update(dataSource)
          .set({ syncSchedule: body.syncSchedule })
          .where(eq(dataSource.id, existing.id))
          .returning();

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "knowledge.schedule_updated",
            resourceType: "data_source",
            resourceId: existing.id,
            ...extractRequestAuditMeta(c),
            diff: { syncSchedule: body.syncSchedule },
          },
          tx,
        );

        return rows;
      });

      return c.json({ source: updated });
    },
  )
  .patch(
    "/:sourceId/publish",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { knowledge: ["sync"] },
      })(c, next),
    validate("json", publishSourceInputSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const body = c.req.valid("json");

      await assertAgentInWorkspace(workspaceId, agentId);
      const source = await setSourcePublished({
        workspaceId,
        agentId,
        sourceId: c.req.param("sourceId") ?? "",
        userId: c.var.user.id,
        published: body.published,
        slug: body.slug,
        auditMeta: extractRequestAuditMeta(c),
      });
      return c.json({ source });
    },
  )
  .post(
    "/:sourceId/resync",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { knowledge: ["sync"] },
      })(c, next),
    validate("json", resyncSourceInputSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const sourceId = c.req.param("sourceId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      await assertAgentInWorkspace(workspaceId, agentId);
      if (isEmbeddingLive() && !body.purged) {
        await assertWorkspaceSpendCap({
          workspaceId,
          agentId,
          channel: "knowledge_resync",
        });
      }

      const [source] = await db
        .select()
        .from(dataSource)
        .where(
          and(
            eq(dataSource.id, sourceId),
            eq(dataSource.workspaceId, workspaceId),
            eq(dataSource.agentId, agentId),
          ),
        )
        .limit(1);

      if (!source) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Source not found",
        });
      }

      const [activeJob] = await db
        .select({ id: ingestionJob.id })
        .from(ingestionJob)
        .where(
          and(
            eq(ingestionJob.sourceId, source.id),
            inArray(ingestionJob.status, ["queued", "processing"]),
          ),
        )
        .limit(1);

      if (source.status === "indexing" || activeJob) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "knowledge.already_indexing",
          message: "Source is already indexing",
        });
      }

      if (body.purged) {
        await db.transaction(async (tx) => {
          await tx
            .delete(documentChunk)
            .where(
              and(
                eq(documentChunk.workspaceId, workspaceId),
                eq(documentChunk.sourceId, source.id),
              ),
            );

          await tx
            .update(dataSource)
            .set({
              status: "ready",
              totalChunks: 0,
              totalTokens: 0,
              contentHash: `purged:${Date.now()}`,
              lastSyncedAt: new Date(),
              // Purged content leaves the help center too (#520): the kept
              // article text goes and the item is hidden. Its address stays
              // reserved, so publishing new content restores the link.
              articleBody: null,
              publishedAt: null,
            })
            .where(eq(dataSource.id, source.id));

          await recordAuditEvent(
            {
              workspaceId,
              actorType: "user",
              actorId: userId,
              action: "knowledge.source_purged",
              resourceType: "data_source",
              resourceId: source.id,
              ...extractRequestAuditMeta(c),
              ...(source.publishedAt ? { diff: { unpublished: true } } : {}),
            },
            tx,
          );
        });

        return c.json({
          sourceId: source.id,
          status: "ready" as const,
          purged: true,
          totalChunks: 0,
        });
      }

      if (body.content) {
        if (
          source.type === "file" &&
          (source.metadata?.contentType === "application/pdf" ||
            source.metadata?.contentType === KNOWLEDGE_XLSX_CONTENT_TYPE ||
            /\.(pdf|xlsx)$/i.test(source.name))
        ) {
          throw new HttpException(HttpStatusCode.BAD_REQUEST, {
            code: "knowledge.invalid_inline_resync",
            message:
              "Binary PDF or XLSX sources cannot be resynced with inline text content",
          });
        }

        const contentBuffer = Buffer.from(body.content, "utf8");
        const incomingHash = createHash("sha256")
          .update(contentBuffer)
          .digest("hex");

        // #623: the same text in another chunk-context mode re-indexes.
        if (
          incomingHash === source.contentHash &&
          source.status === "ready" &&
          hasChunkContextMark(source.metadata) === isChunkContextEnabled()
        ) {
          await db
            .update(dataSource)
            .set({ lastSyncedAt: new Date() })
            .where(eq(dataSource.id, source.id));

          return c.json({
            sourceId: source.id,
            status: "ready" as const,
            unchanged: true,
            totalChunks: source.totalChunks,
          });
        }

        const prevBytes =
          typeof source.metadata?.sizeBytes === "number"
            ? source.metadata.sizeBytes
            : 0;
        const deltaBytes = Math.max(0, contentBuffer.byteLength - prevBytes);
        if (deltaBytes > 0) {
          await assertWorkspaceStorageQuota(workspaceId, deltaBytes);
        }

        const resolvedContentType =
          typeof source.metadata?.contentType === "string" &&
          source.metadata.contentType.length > 0
            ? source.metadata.contentType
            : source.type === "qa"
              ? "application/x-qa+json"
              : "text/plain";

        // The new text travels in the job; the worker indexes it.
        const content = body.content;
        const queued = await db.transaction(async (tx) => {
          const result = await queueSourceIngestion(tx, {
            workspaceId,
            agentId,
            sourceId: source.id,
            inline: {
              content,
              name: source.name,
              type: source.type,
              contentType: resolvedContentType,
            },
          });
          await keepArticleBody(
            tx,
            { workspaceId, sourceId: source.id },
            content,
          );
          await recordAuditEvent(
            {
              workspaceId,
              actorType: "user",
              actorId: userId,
              action: "knowledge.job_enqueued",
              resourceType: "data_source",
              resourceId: source.id,
              ...extractRequestAuditMeta(c),
              diff: { jobId: result.jobId },
            },
            tx,
          );
          return result;
        });

        return c.json(
          {
            jobId: queued.jobId,
            sourceId: queued.sourceId,
            status: "queued" as const,
            unchanged: false,
          },
          202,
        );
      }

      // A stored file or a website is read again by the worker.
      return c.json(
        await queueExistingSource({
          workspaceId,
          agentId,
          sourceId: source.id,
          userId,
          auditMeta: extractRequestAuditMeta(c),
        }),
        202,
      );
    },
  )
  .post(
    "/:sourceId/process",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { knowledge: ["create"] },
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const sourceId = c.req.param("sourceId") ?? "";

      await assertAgentInWorkspace(workspaceId, agentId);

      return c.json(
        await queueExistingSource({
          workspaceId,
          agentId,
          sourceId,
          userId: c.var.user.id,
          auditMeta: extractRequestAuditMeta(c),
          // A retry while the run is still queued waits on that run.
          joinActive: true,
          spendCapChannel: "knowledge_process",
        }),
        202,
      );
    },
  )
  .delete(
    "/:sourceId",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { knowledge: ["delete"] },
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const sourceId = c.req.param("sourceId") ?? "";

      const [source] = await db
        .select()
        .from(dataSource)
        .where(
          and(
            eq(dataSource.id, sourceId),
            eq(dataSource.workspaceId, workspaceId),
            eq(dataSource.agentId, agentId),
          ),
        )
        .limit(1);

      if (!source) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Source not found",
        });
      }

      const [activeJob] = await db
        .select({ id: ingestionJob.id })
        .from(ingestionJob)
        .where(
          and(
            eq(ingestionJob.sourceId, source.id),
            inArray(ingestionJob.status, ["queued", "processing"]),
          ),
        )
        .limit(1);

      if (source.status === "indexing" || activeJob) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "knowledge.already_indexing",
          message: "Source cannot be deleted while indexing",
        });
      }

      // Chunks (vectors) and the source go together or not at all: a failed
      // delete never leaves a listed source with no chunks, or orphan chunks.
      await db.transaction(async (tx) => {
        await tx
          .delete(documentChunk)
          .where(
            and(
              eq(documentChunk.workspaceId, workspaceId),
              eq(documentChunk.sourceId, source.id),
            ),
          );
        await tx
          .delete(dataSource)
          .where(
            and(
              eq(dataSource.id, source.id),
              eq(dataSource.workspaceId, workspaceId),
            ),
          );
      });

      // The stored file goes once the rows are gone (best effort).
      if (source.storagePath) {
        try {
          const { url } = await getDeleteUrl({ path: source.storagePath });
          await fetch(url, {
            method: "DELETE",
            signal: AbortSignal.timeout(5000),
          });
        } catch (error) {
          logger.warn(
            { error, sourceId: source.id },
            "S3 cleanup failed during source deletion",
          );
        }
      }

      return c.json({ deleted: true, sourceId: source.id });
    },
  );
