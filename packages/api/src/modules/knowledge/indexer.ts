import { createHash } from "node:crypto";
import * as z from "zod";

import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  ne,
  sql,
} from "@workspace/db";
import {
  aiCostEvent,
  dataSource,
  dbClockUtc,
  documentChunk,
  ingestionJob,
  sallaResyncRequest,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  HttpStatusCode,
  KNOWLEDGE_XLSX_CONTENT_TYPE,
} from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { generateId, HttpException } from "@workspace/shared/utils";
import { getSignedUrl } from "@workspace/storage/server";

import {
  configuredEmbeddingOrigin,
  expectedSourceEmbeddingModel,
  isConfiguredEmbeddingOrigin,
  isEmbeddingLive,
  resolveSourceEmbeddingModel,
} from "../ai/provider";
import { recordAuditEvent } from "../audit/service";
import { workspaceStorageBytes } from "../billing/storage-usage";
import {
  calculateEmbeddingCostUsd,
  isMeteredEmbedding,
} from "../chat/model-gateway";
import { assertWorkspaceId } from "../core/contracts";
import {
  CONNECTOR_SYNC_FAILURE,
  isConnectorSource,
  readConnectorSource,
} from "../integrations/knowledge-sync";
import { SALLA_SOURCE_INTEGRATION } from "../integrations/salla/service";
import { ZID_SOURCE_INTEGRATION } from "../integrations/zid/service";
import { chunkEmbeddingText, isChunkContextEnabled } from "./chunker";
import {
  crawlWebsite,
  isStorePolicyUrl,
  STORE_POLICIES_FOCUS,
} from "./crawler";
import { migrateAgentEmbeddings } from "./embedding-migration";

export { deleteFinishedMigrationStage } from "./embedding-migration";
import { createDefaultEmbeddingProvider } from "./embeddings";
import { createUnpdfDocumentParser } from "./parser";

import type { ConfiguredEmbeddingOrigin } from "../ai/provider";
import type { StorageExecutor } from "../billing/storage-usage";
import type {
  IDocumentParser,
  IEmbeddingProvider,
  IVectorStore,
} from "../core/contracts";
import type { SQL } from "@workspace/db";

const MAX_ATTEMPTS = 3;
/** First retry waits this long; each further retry doubles it. */
export const RETRY_BASE_DELAY_MS = 30_000;
export const RETRY_MAX_DELAY_MS = 15 * 60_000;
/** How often a worker refreshes the lease on the job it is processing. */
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
/** A single attempt is abandoned (and retried) after this long. */
const DEFAULT_MAX_ATTEMPT_MS = 30 * 60_000;

/** Exponential backoff before retry number `attempts` + 1. */
export function retryDelayMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(RETRY_BASE_DELAY_MS * 2 ** exponent, RETRY_MAX_DELAY_MS);
}
const EMBEDDING_BATCH_SIZE = 100;
const DB_INSERT_BATCH_SIZE = 200;
export const MAX_SOURCES_PER_AGENT = 50;

const claimedJobRowSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  source_id: z.string().nullable(),
  agent_id: z.string().nullable(),
  type: z.enum(["crawl", "file", "inline", "migrate"]),
  payload: z.record(z.string(), z.unknown()).nullable(),
  attempts: z.number(),
});

type ClaimedJob = z.infer<typeof claimedJobRowSchema>;

/** Text an inline job carries for the worker to index. */
export const inlineJobPayloadSchema = z.object({
  content: z.string(),
  name: z.string(),
  type: z.enum(["file", "url", "text", "qa"]),
  contentType: z.string(),
});

export type InlineJobPayload = z.infer<typeof inlineJobPayloadSchema>;

/** The target of a migrate job, and who asked for it. */
export const migrateJobPayloadSchema = z.object({
  targetModel: z.string(),
  targetDimensions: z.number().int().positive(),
  actorUserId: z.string().optional(),
});

export interface IndexerDependencies {
  parser?: IDocumentParser;
  embedder?: IEmbeddingProvider;
  vectorStore?: IVectorStore;
}

/** Failure messages of a website reading; failure-reason.ts passes them on. */
export const CRAWL_FAILURE = {
  empty: "No crawlable text content extracted from target URL",
  notFound: "Website address could not be found",
  noResponse: "Website did not respond in time",
  blocked: "Website address is not allowed",
  unreadable: "Website could not be read",
} as const;

/**
 * The embedding model the agent's stored vectors come from (its latest ready
 * source with chunks). A new source inherits it, so it is indexed in the same
 * space instead of the column default (provenance, issue #199).
 */
export async function agentEmbeddingModel(
  workspaceId: string,
  agentId: string,
): Promise<string | undefined> {
  const [latest] = await db
    .select({ embeddingModel: dataSource.embeddingModel })
    .from(dataSource)
    .where(
      and(
        eq(dataSource.workspaceId, workspaceId),
        eq(dataSource.agentId, agentId),
        eq(dataSource.status, "ready"),
        gt(dataSource.totalChunks, 0),
      ),
    )
    .orderBy(desc(dataSource.updatedAt))
    .limit(1);
  return latest?.embeddingModel;
}

/** Sources whose vectors came from this origin (isConfiguredEmbeddingOrigin in SQL). */
function originCondition(origin: ConfiguredEmbeddingOrigin): SQL | undefined {
  return and(
    eq(dataSource.embeddingProvider, origin.embeddingProvider),
    origin.embeddingEndpoint === null
      ? isNull(dataSource.embeddingEndpoint)
      : eq(dataSource.embeddingEndpoint, origin.embeddingEndpoint),
  );
}

/** A website source is read by the worker from its seed URL. */
export function isCrawlSource(source: {
  type: string;
  storagePath: string | null;
  metadata: Record<string, unknown> | null;
}): boolean {
  return (
    source.type === "url" &&
    !source.storagePath &&
    typeof source.metadata?.seedUrl === "string"
  );
}

/** A store catalog synced from Salla (#99): read by the worker from its API. */
export function isSallaCatalogSource(source: {
  type: string;
  storagePath: string | null;
  metadata: Record<string, unknown> | null;
}): boolean {
  return (
    source.type === "url" &&
    !source.storagePath &&
    source.metadata?.integration === SALLA_SOURCE_INTEGRATION
  );
}

/** A store catalog synced from Zid (#100): read by the worker from its API. */
export function isZidCatalogSource(source: {
  type: string;
  storagePath: string | null;
  metadata: Record<string, unknown> | null;
}): boolean {
  return (
    source.type === "url" &&
    !source.storagePath &&
    source.metadata?.integration === ZID_SOURCE_INTEGRATION
  );
}

/**
 * A source the worker reads again from the network (a website, a synced
 * store, or a page or file imported by a knowledge connector), so it can be
 * re-synced by hand or on a schedule.
 */
export function isRemoteSource(source: {
  type: string;
  storagePath: string | null;
  metadata: Record<string, unknown> | null;
}): boolean {
  return (
    isCrawlSource(source) ||
    isSallaCatalogSource(source) ||
    isZidCatalogSource(source) ||
    isConnectorSource(source)
  );
}

function metaNumber(
  metadata: Record<string, unknown> | null,
  key: string,
): number | undefined {
  const value = metadata?.[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/** A crawler failure as one of the stable messages a person can act on. */
function crawlFailureMessage(error: unknown): string {
  const code = error instanceof HttpException ? (error.code ?? "") : "";
  if (code === "ssrf.dns_resolution_failed") return CRAWL_FAILURE.notFound;
  if (code === "http.timeout") return CRAWL_FAILURE.noResponse;
  if (code.startsWith("ssrf.")) return CRAWL_FAILURE.blocked;
  return CRAWL_FAILURE.unreadable;
}

/** The worker's own refusal reasons (public, see failure-reason.ts). */
export const INGEST_REFUSED = {
  spendCap: "Workspace monthly AI spend limit reached",
  storage: "Workspace storage quota exceeded",
} as const;

/**
 * A workspace gate said no, or inline text cannot be parsed. Trying again
 * cannot help until the workspace or the text changes (next month, a larger
 * plan, freed space, corrected text), so it is not retried: the source fails
 * with the reason and the person retries it from the list.
 */
class IngestionRefusedError extends Error {
  override name = "IngestionRefusedError";
}

/**
 * A completed website reading, in the workspace audit log. The request only
 * logs that it queued the reading; the outcome (pages, chunks) is known here.
 */
async function recordWebsiteCrawled(
  tx: Transaction,
  source: { id: string; workspaceId: string },
  metadata: Record<string, unknown> | null,
  totalChunks: number,
): Promise<void> {
  await recordAuditEvent(
    {
      workspaceId: source.workspaceId,
      actorType: "system",
      action: "knowledge.website_crawled",
      resourceType: "data_source",
      resourceId: source.id,
      diff: {
        seedUrl: metadata?.seedUrl ?? null,
        pagesCount: metaNumber(metadata, "pagesCount") ?? 0,
        totalChunks,
      },
    },
    tx,
  );
}

/** Today's plan limits. Billing loads lazily so the worker starts light. */
async function livePlanLimits(workspaceId: string) {
  const { resolveWorkspaceEntitlements } =
    await import("../billing/entitlements");
  return (await resolveWorkspaceEntitlements(workspaceId)).limits;
}

/**
 * Prices embedding batches so the recorded costs always add up to the price
 * of the combined usage: each batch is charged the combined price so far
 * minus what was already recorded, so per-batch rounding never understates
 * spend.
 */
export function createEmbeddingMeter(): (
  model: string,
  tokens: number,
) => number {
  const metered = new Map<string, { tokens: number; usd: number }>();
  return (model, tokens) => {
    const before = metered.get(model) ?? { tokens: 0, usd: 0 };
    const total = before.tokens + tokens;
    const usd = calculateEmbeddingCostUsd(model, total);
    metered.set(model, { tokens: total, usd });
    return Math.max(0, Number((usd - before.usd).toFixed(6)));
  };
}

/**
 * The gates a request checks before it queues work, checked again by the
 * worker with live state right before the work they guard: the spend cap
 * before every billable embedding batch, and storage (today's plan limit and
 * usage) before a website reading is saved. (The crawl page limit is read
 * live in crawlSourceContent.) A request may sit in the queue
 * while either changes. Billing modules load lazily so the worker starts light.
 */
async function assertWorkspaceCanIngest(input: {
  workspaceId: string;
  agentId: string;
  spend?: boolean;
  storage?: {
    executor: StorageExecutor;
    /** This source's current size (already counted in usage). */
    previousBytes: number;
    newBytes: number;
  };
}): Promise<void> {
  if (input.spend && isEmbeddingLive()) {
    const { assertWorkspaceSpendCap } = await import("../abuse/service");
    try {
      await assertWorkspaceSpendCap({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        channel: "knowledge_worker",
      });
    } catch (error) {
      if (
        error instanceof HttpException &&
        error.code === "abuse.spend_cap_exceeded"
      ) {
        throw new IngestionRefusedError(INGEST_REFUSED.spendCap);
      }
      throw error;
    }
  }
  if (input.storage) {
    const [limits, used] = await Promise.all([
      livePlanLimits(input.workspaceId),
      workspaceStorageBytes(input.workspaceId, input.storage.executor),
    ]);
    const after = used - input.storage.previousBytes + input.storage.newBytes;
    if (after > limits.maxStorageBytes) {
      throw new IngestionRefusedError(INGEST_REFUSED.storage);
    }
  }
}

/**
 * The authoritative storage check for a website reading, inside its result
 * transaction. A per-workspace lock makes concurrent readings check and
 * commit one at a time, so two workers cannot both fit the same headroom.
 */
async function assertReadingFitsStorage(
  tx: Transaction,
  source: {
    workspaceId: string;
    agentId: string;
    metadata: Record<string, unknown> | null;
  },
  sizeBytes: number,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`knowledge-storage:${source.workspaceId}`}))`,
  );
  await assertWorkspaceCanIngest({
    workspaceId: source.workspaceId,
    agentId: source.agentId,
    storage: {
      executor: tx,
      previousBytes: metaNumber(source.metadata, "sizeBytes") ?? 0,
      newBytes: sizeBytes,
    },
  });
}

/**
 * Reads the source's website and returns it as one markdown document plus the
 * metadata the UI shows (pages read, pages skipped, the site's title).
 */
async function crawlSourceContent(
  source: {
    workspaceId: string;
    agentId: string;
    metadata: Record<string, unknown> | null;
  },
  signal: AbortSignal | undefined,
): Promise<{ buffer: Buffer; metadata: Record<string, unknown> }> {
  // The address as asked for (the stored seedUrl is its canonical form, and
  // canonicalizing twice could fetch a different path).
  const requestUrl = source.metadata?.requestUrl;
  const seedUrl =
    typeof requestUrl === "string"
      ? requestUrl
      : String(source.metadata?.seedUrl);
  let result: Awaited<ReturnType<typeof crawlWebsite>>;
  try {
    result = await crawlWebsite({
      seedUrl,
      maxDepth: metaNumber(source.metadata, "maxDepth"),
      // Today's plan decides how far a reading may go, not the plan the
      // source was first read under (a legacy source saved no limit).
      maxPages: Math.min(
        metaNumber(source.metadata, "maxPages") ?? Number.POSITIVE_INFINITY,
        (await livePlanLimits(source.workspaceId)).maxCrawlPages,
      ),
      signal,
      // A demo bot (#580) reads the store's FAQ, shipping and returns first.
      prioritize:
        source.metadata?.focus === STORE_POLICIES_FOCUS
          ? isStorePolicyUrl
          : undefined,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(crawlFailureMessage(error), { cause: error });
  }
  if (result.pages.length === 0) throw new Error(CRAWL_FAILURE.empty);

  const markdown = result.pages
    .map(
      (page) => `# ${page.title}\nSource: ${page.url}\n\n${page.textContent}`,
    )
    .join("\n\n---\n\n");
  const buffer = Buffer.from(markdown, "utf8");

  // Early check, before any embedding is paid for; the result transaction
  // checks again under a lock (assertReadingFitsStorage).
  await assertWorkspaceCanIngest({
    workspaceId: source.workspaceId,
    agentId: source.agentId,
    storage: {
      executor: db,
      previousBytes: metaNumber(source.metadata, "sizeBytes") ?? 0,
      newBytes: buffer.byteLength,
    },
  });

  const firstPage = result.pages[0];
  return {
    buffer,
    metadata: {
      contentType: "text/markdown",
      sizeBytes: buffer.byteLength,
      origin: result.origin,
      pagesCount: result.pages.length,
      skippedCount: result.skippedCount,
      // The crawler falls back to the URL when a page has no <title>.
      siteTitle:
        firstPage && !/^https?:\/\//i.test(firstPage.title)
          ? firstPage.title.slice(0, 200)
          : null,
    },
  };
}

/**
 * Right before a run reads a synced store (Salla or Zid): the product
 * changes asked for until now are read by it, so their request goes (see
 * drainSallaResyncRequests). Only while this attempt holds its lease.
 */
async function clearSallaResyncRequest(
  sourceId: string,
  lease: AttemptLease,
): Promise<void> {
  await db.delete(sallaResyncRequest).where(
    and(
      eq(sallaResyncRequest.sourceId, sourceId),
      lease.jobId && lease.leaseAttempt !== undefined
        ? exists(
            db
              .select({ id: ingestionJob.id })
              .from(ingestionJob)
              .where(
                and(
                  eq(ingestionJob.id, lease.jobId),
                  eq(ingestionJob.status, "processing"),
                  eq(ingestionJob.attempts, lease.leaseAttempt),
                ),
              ),
          )
        : undefined,
    ),
  );
}

/**
 * A page or file imported by a knowledge connector (#513), read again with
 * the workspace's stored grant. Disconnected, or no longer shared: final
 * (reconnecting or re-importing is the fix); anything else is retried.
 */
async function connectorSourceContent(
  source: {
    workspaceId: string;
    agentId: string;
    metadata: Record<string, unknown> | null;
  },
  signal: AbortSignal | undefined,
): Promise<{ buffer: Buffer }> {
  let read: Awaited<ReturnType<typeof readConnectorSource>>;
  try {
    read = await readConnectorSource(source);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (
      error instanceof Error &&
      (error.message === CONNECTOR_SYNC_FAILURE.disconnected ||
        error.message === CONNECTOR_SYNC_FAILURE.gone ||
        error.message === CONNECTOR_SYNC_FAILURE.empty)
    ) {
      throw new IngestionRefusedError(error.message, { cause: error });
    }
    throw error;
  }
  // Early check, before any embedding is paid for; the result transaction
  // checks again under a lock (assertReadingFitsStorage).
  await assertWorkspaceCanIngest({
    workspaceId: source.workspaceId,
    agentId: source.agentId,
    storage: {
      executor: db,
      previousBytes: metaNumber(source.metadata, "sizeBytes") ?? 0,
      newBytes: read.buffer.byteLength,
    },
  });
  return { buffer: read.buffer };
}

/**
 * Reads a synced store (Salla #99, Zid #100) as one markdown document. A
 * store that is no longer connected, or that refuses the product read,
 * fails without retries (reconnecting is the fix); any other store error is
 * retried like a website that did not answer.
 */
async function storeCatalogContent(
  source: {
    workspaceId: string;
    agentId: string;
    metadata: Record<string, unknown> | null;
  },
  signal: AbortSignal | undefined,
): Promise<{
  buffer: Buffer;
  name: string | null;
  metadata: Record<string, unknown>;
}> {
  const { readCatalogSource, failure } =
    source.metadata?.integration === ZID_SOURCE_INTEGRATION
      ? await import("../integrations/zid/catalog").then((module) => ({
          readCatalogSource: module.readZidCatalogSource,
          failure: module.ZID_CATALOG_FAILURE,
        }))
      : await import("../integrations/salla/catalog").then((module) => ({
          readCatalogSource: module.readSallaCatalogSource,
          failure: module.SALLA_CATALOG_FAILURE,
        }));
  let read: Awaited<ReturnType<typeof readCatalogSource>>;
  try {
    read = await readCatalogSource(source.workspaceId, { signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (
      error instanceof Error &&
      (error.message === failure.disconnected ||
        error.message === failure.forbidden)
    ) {
      throw new IngestionRefusedError(error.message, { cause: error });
    }
    throw error instanceof Error && error.message === failure.unreadable
      ? error
      : new Error(failure.unreadable, { cause: error });
  }

  // Early check, before any embedding is paid for; the result transaction
  // checks again under a lock (assertReadingFitsStorage).
  await assertWorkspaceCanIngest({
    workspaceId: source.workspaceId,
    agentId: source.agentId,
    storage: {
      executor: db,
      previousBytes: metaNumber(source.metadata, "sizeBytes") ?? 0,
      newBytes: read.buffer.byteLength,
    },
  });
  const origin = read.metadata.origin;
  return {
    buffer: read.buffer,
    // Listed like a website: by the store's address.
    name: typeof origin === "string" && origin ? origin.slice(0, 255) : null,
    metadata: read.metadata,
  };
}

export interface IngestionOutcome {
  /** Null for an agent-wide job (embedding migration). */
  sourceId: string | null;
  status: "ready" | "failed";
  deduplicated: boolean;
  totalChunks: number;
  totalTokens: number;
  errorMessage?: string;
}

export interface SourceOverrideMetadata {
  name: string;
  type: "file" | "url" | "text" | "qa";
  contentType: string;
  sizeBytes: number;
}

function resolveSourceContentType(source: {
  type: string;
  name: string;
  metadata: Record<string, unknown> | null;
}): string {
  const metaContentType = source.metadata?.contentType;
  if (typeof metaContentType === "string" && metaContentType.length > 0) {
    return metaContentType;
  }

  if (source.type === "qa") {
    return "application/x-qa+json";
  }

  if (source.type === "file") {
    const lowerName = source.name.toLowerCase();
    if (lowerName.endsWith(".csv")) return "text/csv";
    if (lowerName.endsWith(".xlsx")) return KNOWLEDGE_XLSX_CONTENT_TYPE;
    if (lowerName.endsWith(".json")) return "application/json";
    if (lowerName.endsWith(".md") || lowerName.endsWith(".markdown")) {
      return "text/markdown";
    }
    if (lowerName.endsWith(".txt")) return "text/plain";
    return "application/pdf";
  }

  return "text/plain";
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The job was reaped and reclaimed while this attempt was still running. */
class LeaseLostError extends Error {
  override name = "LeaseLostError";
}

/**
 * Locks the job row and checks this attempt still owns it, so a run that
 * lost its lease can never overwrite chunks or the newer attempt's status.
 */
async function assertLease(
  tx: Transaction,
  jobId: string | undefined,
  leaseAttempt: number | undefined,
  workspaceId: string | undefined,
): Promise<void> {
  if (!jobId || leaseAttempt === undefined) return;
  const [held] = await tx
    .select({ id: ingestionJob.id })
    .from(ingestionJob)
    .where(
      and(
        eq(ingestionJob.id, jobId),
        eq(ingestionJob.status, "processing"),
        eq(ingestionJob.attempts, leaseAttempt),
        // The job must still belong to the workspace this run read it in
        // (a demo claim moves jobs between workspaces).
        workspaceId ? eq(ingestionJob.workspaceId, workspaceId) : undefined,
      ),
    )
    .for("update");
  if (!held) throw new LeaseLostError("Ingestion job lease lost");
}

/**
 * Throws once the attempt was abandoned (deadline or lost lease). Called at
 * the end of every result transaction: the commit runs right after it, so a
 * transaction that was blocked past the deadline rolls back instead.
 */
function assertNotAbandoned(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new LeaseLostError("Ingestion attempt abandoned");
}

interface AttemptLease {
  jobId?: string;
  /** The workspace the job was claimed in; the lease holds only there. */
  workspaceId?: string;
  leaseAttempt?: number;
  signal?: AbortSignal;
}

/**
 * The only way an ingestion attempt writes: lock the job row, check the
 * attempt still owns it, run the writes, then check the attempt was not
 * abandoned while they ran. A transaction that blocks past the deadline (or
 * outlives the lease) rolls back instead of committing.
 */
function leasedTransaction<T>(
  lease: AttemptLease,
  writes: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await assertLease(tx, lease.jobId, lease.leaseAttempt, lease.workspaceId);
    const result = await writes(tx);
    assertNotAbandoned(lease.signal);
    return result;
  });
}

/** Cheap unlocked lease check before more billable work. */
async function assertLeaseLive(input: {
  jobId?: string;
  workspaceId?: string;
  leaseAttempt?: number;
  signal?: AbortSignal;
}): Promise<void> {
  assertNotAbandoned(input.signal);
  if (!input.jobId || input.leaseAttempt === undefined) return;
  const [held] = await db
    .select({ id: ingestionJob.id })
    .from(ingestionJob)
    .where(
      and(
        eq(ingestionJob.id, input.jobId),
        eq(ingestionJob.status, "processing"),
        eq(ingestionJob.attempts, input.leaseAttempt),
        input.workspaceId
          ? eq(ingestionJob.workspaceId, input.workspaceId)
          : undefined,
      ),
    );
  if (!held) throw new LeaseLostError("Ingestion job lease lost");
  // The deadline may have fired while the query ran.
  assertNotAbandoned(input.signal);
}

export async function processSourceIngestion(
  input: {
    workspaceId: string;
    sourceId: string;
    jobId?: string;
    /** The attempt number this run claimed; fences every result write. */
    leaseAttempt?: number;
    /** Aborted when the attempt is abandoned; no further billable work. */
    signal?: AbortSignal;
    fileBuffer?: Buffer;
    /**
     * Check fileBuffer against today's storage limit before it is saved
     * (inline text a request queued; a website reading is always checked).
     */
    checkStorage?: boolean;
    retryOnFailure?: boolean;
    overrideMeta?: SourceOverrideMetadata;
  },
  deps: IndexerDependencies = {},
): Promise<IngestionOutcome> {
  const workspaceId = assertWorkspaceId(input.workspaceId);
  const parser = deps.parser ?? createUnpdfDocumentParser();
  const embedder = deps.embedder ?? createDefaultEmbeddingProvider();
  const retryOnFailure = input.retryOnFailure ?? false;

  const [source] = await db
    .select()
    .from(dataSource)
    .where(
      and(
        eq(dataSource.id, input.sourceId),
        eq(dataSource.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  if (!source) {
    throw new Error(`Data source not found: ${input.sourceId}`);
  }

  const wasAlreadyReady = source.status === "ready" && source.totalChunks > 0;
  const previousHash = source.contentHash;
  const expectedDims = embedder.getDimensions();
  if (source.embeddingDimensions !== expectedDims) {
    const errMsg = `Embedding dimension mismatch: expected ${source.embeddingDimensions}, got ${expectedDims}`;
    await markFailed(
      source.id,
      input.jobId,
      errMsg,
      retryOnFailure,
      wasAlreadyReady,
      input.leaseAttempt,
      workspaceId,
    );
    return {
      sourceId: source.id,
      status: "failed",
      deduplicated: false,
      totalChunks: 0,
      totalTokens: 0,
      errorMessage: errMsg,
    };
  }

  let effectiveSource = input.overrideMeta
    ? {
        ...source,
        name: input.overrideMeta.name,
        type: input.overrideMeta.type,
        metadata: {
          ...source.metadata,
          contentType: input.overrideMeta.contentType,
          sizeBytes: input.overrideMeta.sizeBytes,
          inline: true,
        },
      }
    : source;

  try {
    if (!wasAlreadyReady) {
      await leasedTransaction(input, async (tx) => {
        await tx
          .update(dataSource)
          .set({ status: "indexing" })
          .where(eq(dataSource.id, source.id));
      });
    }

    let fileBuffer = input.fileBuffer;
    /** A connector source's new text, for its help center article. */
    let refreshedArticleBody: string | undefined;
    /** Size of a fresh website reading; checked again when it is saved. */
    let crawledBytes: number | undefined;
    /** Size checked against storage under a lock when the result is saved. */
    let checkedBytes =
      input.checkStorage && fileBuffer ? fileBuffer.byteLength : undefined;
    if (checkedBytes !== undefined) {
      // Early check, before any embedding is paid for.
      await assertWorkspaceCanIngest({
        workspaceId,
        agentId: source.agentId,
        storage: {
          executor: db,
          previousBytes: metaNumber(source.metadata, "sizeBytes") ?? 0,
          newBytes: checkedBytes,
        },
      });
    }
    if (!fileBuffer && isCrawlSource(source)) {
      const crawled = await crawlSourceContent(source, input.signal);
      fileBuffer = crawled.buffer;
      crawledBytes = crawled.buffer.byteLength;
      checkedBytes = crawledBytes;
      effectiveSource = {
        ...effectiveSource,
        metadata: { ...effectiveSource.metadata, ...crawled.metadata },
      };
    } else if (
      !fileBuffer &&
      (isSallaCatalogSource(source) || isZidCatalogSource(source))
    ) {
      await clearSallaResyncRequest(source.id, input);
      const synced = await storeCatalogContent(source, input.signal);
      fileBuffer = synced.buffer;
      checkedBytes = synced.buffer.byteLength;
      effectiveSource = {
        ...effectiveSource,
        name: synced.name ?? effectiveSource.name,
        metadata: { ...effectiveSource.metadata, ...synced.metadata },
      };
    } else if (!fileBuffer && isConnectorSource(source)) {
      const synced = await connectorSourceContent(source, input.signal);
      fileBuffer = synced.buffer;
      checkedBytes = synced.buffer.byteLength;
      // The name stays as the owner left it; the size is the new reading's,
      // so storage counts what is indexed now.
      effectiveSource = {
        ...effectiveSource,
        metadata: {
          ...effectiveSource.metadata,
          sizeBytes: synced.buffer.byteLength,
        },
      };
      // A help center article shows the page's current text (#520).
      if (source.articleBody !== null) {
        refreshedArticleBody = synced.buffer.toString("utf8");
      }
    }

    let storageUrl: string | undefined;
    if (!fileBuffer) {
      if (!source.storagePath) {
        throw new Error("Source has neither fileBuffer nor storagePath");
      }
      const signed = await getSignedUrl({ path: source.storagePath });
      storageUrl = signed.url;
    }

    const parsed = await parser
      .parse({
        workspaceId,
        sourceId: source.id,
        fileBuffer,
        storageUrl,
        contentType: resolveSourceContentType(effectiveSource),
        filename: effectiveSource.name,
        signal: input.signal,
      })
      .catch((error: unknown) => {
        // Text handed in with the job (inline) reads the same way every
        // time: a parse failure is final, not worth a retry.
        if (
          input.fileBuffer &&
          error instanceof Error &&
          !input.signal?.aborted
        ) {
          throw new IngestionRefusedError(error.message, { cause: error });
        }
        throw error;
      });

    // Reuse only vectors from the configured embedding space (provenance):
    // its model, and the provider and endpoint that served it.
    const expectedModel = !deps.embedder
      ? expectedSourceEmbeddingModel(source.embeddingModel)
      : source.embeddingModel;
    const origin = configuredEmbeddingOrigin();
    // #623: vectors embedded with title + heading are only reused in that mode.
    const chunkContext = isChunkContextEnabled();

    if (
      wasAlreadyReady &&
      parsed.contentHash === previousHash &&
      source.embeddingModel === expectedModel &&
      source.embeddingDimensions === expectedDims &&
      (!!deps.embedder || isConfiguredEmbeddingOrigin(source)) &&
      hasChunkContextMark(source.metadata) === chunkContext
    ) {
      await leasedTransaction(input, async (tx) => {
        await tx
          .update(dataSource)
          // Unchanged text can still come with new reading details (a
          // website's skipped pages or title).
          .set({
            status: "ready",
            metadata: markChunkContext(effectiveSource.metadata, chunkContext),
            lastSyncedAt: new Date(),
          })
          .where(eq(dataSource.id, source.id));

        if (input.jobId) {
          await tx
            .update(ingestionJob)
            .set({
              status: "completed",
              completedAt: new Date(),
              payload: null,
            })
            .where(eq(ingestionJob.id, input.jobId));
        }
        if (crawledBytes !== undefined) {
          await recordWebsiteCrawled(
            tx,
            source,
            effectiveSource.metadata,
            source.totalChunks,
          );
        }
      });

      return {
        sourceId: source.id,
        status: "ready",
        deduplicated: true,
        totalChunks: source.totalChunks,
        totalTokens: source.totalTokens,
      };
    }

    const [duplicate] = await db
      .select()
      .from(dataSource)
      .where(
        and(
          eq(dataSource.workspaceId, workspaceId),
          eq(dataSource.agentId, source.agentId),
          eq(dataSource.contentHash, parsed.contentHash),
          eq(dataSource.status, "ready"),
          eq(dataSource.embeddingDimensions, expectedDims),
          eq(dataSource.embeddingModel, expectedModel),
          deps.embedder ? undefined : originCondition(origin),
          ne(dataSource.id, source.id),
        ),
      )
      .limit(1);

    // With chunk context on, vectors carry their own source's title, so
    // another source's are never cloned; with it off, only bare vectors are.
    if (
      duplicate &&
      !chunkContext &&
      !hasChunkContextMark(duplicate.metadata)
    ) {
      const clonedCount = await leasedTransaction(input, async (tx) => {
        if (checkedBytes !== undefined) {
          await assertReadingFitsStorage(tx, source, checkedBytes);
        }
        const existingChunks = await tx
          .select()
          .from(documentChunk)
          .where(
            and(
              eq(documentChunk.workspaceId, workspaceId),
              eq(documentChunk.sourceId, duplicate.id),
            ),
          )
          .orderBy(asc(documentChunk.chunkIndex));

        await tx
          .delete(documentChunk)
          .where(
            and(
              eq(documentChunk.workspaceId, workspaceId),
              eq(documentChunk.sourceId, source.id),
            ),
          );

        for (
          let offset = 0;
          offset < existingChunks.length;
          offset += DB_INSERT_BATCH_SIZE
        ) {
          const batch = existingChunks.slice(
            offset,
            offset + DB_INSERT_BATCH_SIZE,
          );
          await tx.insert(documentChunk).values(
            batch.map((chunk) => ({
              sourceId: source.id,
              workspaceId,
              agentId: source.agentId,
              chunkIndex: chunk.chunkIndex,
              content: chunk.content,
              tokenCount: chunk.tokenCount,
              pageNumber: chunk.pageNumber,
              heading: chunk.heading,
              embedding: chunk.embedding,
            })),
          );
        }

        await tx
          .update(dataSource)
          .set({
            status: "ready",
            name: effectiveSource.name,
            type: effectiveSource.type,
            metadata: markChunkContext(effectiveSource.metadata, false),
            contentHash: parsed.contentHash,
            embeddingModel: duplicate.embeddingModel,
            embeddingDimensions: duplicate.embeddingDimensions,
            embeddingProvider: duplicate.embeddingProvider,
            embeddingEndpoint: duplicate.embeddingEndpoint,
            totalChunks: existingChunks.length,
            totalTokens: duplicate.totalTokens,
            lastSyncedAt: new Date(),
            ...(refreshedArticleBody === undefined
              ? {}
              : { articleBody: refreshedArticleBody }),
          })
          .where(eq(dataSource.id, source.id));

        if (input.jobId) {
          await tx
            .update(ingestionJob)
            .set({
              status: "completed",
              completedAt: new Date(),
              payload: null,
            })
            .where(eq(ingestionJob.id, input.jobId));
        }
        if (crawledBytes !== undefined) {
          await recordWebsiteCrawled(
            tx,
            source,
            effectiveSource.metadata,
            existingChunks.length,
          );
        }

        return existingChunks.length;
      });

      logger.info(
        {
          workspaceId,
          sourceId: source.id,
          duplicateOf: duplicate.id,
          clonedChunks: clonedCount,
        },
        "Reused existing embeddings for duplicate content ingestion",
      );

      return {
        sourceId: source.id,
        status: "ready",
        deduplicated: true,
        totalChunks: clonedCount,
        totalTokens: duplicate.totalTokens,
      };
    }

    if (parsed.chunks.length === 0) {
      const message = "No extractable text found in document";
      throw input.fileBuffer
        ? new IngestionRefusedError(message)
        : new Error(message);
    }

    const allEmbeddings: Array<{ embedding: number[]; tokenCount: number }> =
      [];
    let embeddingModelName = source.embeddingModel;
    let totalTokens = 0;
    const meterBatch = createEmbeddingMeter();

    for (
      let offset = 0;
      offset < parsed.chunks.length;
      offset += EMBEDDING_BATCH_SIZE
    ) {
      await assertLeaseLive(input);
      // Spend may have reached the cap since the request (other jobs, chat).
      await assertWorkspaceCanIngest({
        workspaceId,
        agentId: source.agentId,
        spend: true,
      });
      const batchTexts = parsed.chunks
        .slice(offset, offset + EMBEDDING_BATCH_SIZE)
        .map((c) =>
          chunkEmbeddingText(c.content, {
            title: effectiveSource.name,
            heading: c.heading,
          }),
        );
      const batchOutput = await embedder.generateEmbeddings({
        workspaceId,
        texts: batchTexts,
        ...(isEmbeddingLive() && source.embeddingModel
          ? {
              model: resolveSourceEmbeddingModel(source.embeddingModel),
              dimensions: expectedDims,
            }
          : { dimensions: expectedDims }),
      });
      // The provider has charged for this batch whatever happens next (a
      // refusal before the next batch, a storage refusal, a lost lease), so
      // its spend is recorded now and later spend-cap checks see it.
      if (isMeteredEmbedding(batchOutput.model, batchOutput.totalTokens)) {
        await db.insert(aiCostEvent).values({
          workspaceId,
          agentId: source.agentId,
          model: batchOutput.model,
          promptTokens: batchOutput.totalTokens,
          completionTokens: 0,
          estimatedCostUsd: meterBatch(
            batchOutput.model,
            batchOutput.totalTokens,
          ).toFixed(6),
        });
      }
      if (batchOutput.embeddings.length !== batchTexts.length) {
        throw new Error(
          `Embedding count mismatch: expected ${batchTexts.length}, got ${batchOutput.embeddings.length}`,
        );
      }
      for (const item of batchOutput.embeddings) {
        if (item.embedding.length !== expectedDims) {
          throw new Error(
            `Embedding dimension mismatch: expected ${expectedDims}, got ${item.embedding.length}`,
          );
        }
      }
      embeddingModelName = batchOutput.model;
      totalTokens += batchOutput.totalTokens;
      allEmbeddings.push(...batchOutput.embeddings);
    }

    const chunkRows = parsed.chunks.map((chunk, idx) => ({
      sourceId: source.id,
      workspaceId,
      agentId: source.agentId,
      chunkIndex: idx,
      content: chunk.content,
      tokenCount:
        allEmbeddings[idx]?.tokenCount ?? Math.ceil(chunk.content.length / 4),
      pageNumber: chunk.pageNumber ?? null,
      heading: chunk.heading ?? null,
      embedding: allEmbeddings[idx]?.embedding ?? [],
    }));

    // Re-index rule: replace previous chunks atomically only after new embeddings succeed.
    const totalInserted = await leasedTransaction(input, async (tx) => {
      if (checkedBytes !== undefined) {
        await assertReadingFitsStorage(tx, source, checkedBytes);
      }
      await tx
        .delete(documentChunk)
        .where(
          and(
            eq(documentChunk.workspaceId, workspaceId),
            eq(documentChunk.sourceId, source.id),
          ),
        );

      let insertedCount = 0;
      for (
        let offset = 0;
        offset < chunkRows.length;
        offset += DB_INSERT_BATCH_SIZE
      ) {
        const batch = chunkRows.slice(offset, offset + DB_INSERT_BATCH_SIZE);
        const created = await tx
          .insert(documentChunk)
          .values(batch)
          .returning({ id: documentChunk.id });
        insertedCount += created.length;
      }

      await tx
        .update(dataSource)
        .set({
          status: "ready",
          name: effectiveSource.name,
          type: effectiveSource.type,
          metadata: markChunkContext(effectiveSource.metadata, chunkContext),
          contentHash: parsed.contentHash,
          embeddingModel: embeddingModelName,
          embeddingDimensions: expectedDims,
          ...origin,
          totalChunks: insertedCount,
          totalTokens,
          lastSyncedAt: new Date(),
          ...(refreshedArticleBody === undefined
            ? {}
            : { articleBody: refreshedArticleBody }),
        })
        .where(eq(dataSource.id, source.id));

      if (input.jobId) {
        await tx
          .update(ingestionJob)
          // A finished job keeps no copy of the text it indexed.
          .set({ status: "completed", completedAt: new Date(), payload: null })
          .where(eq(ingestionJob.id, input.jobId));
      }
      if (crawledBytes !== undefined) {
        await recordWebsiteCrawled(
          tx,
          source,
          effectiveSource.metadata,
          insertedCount,
        );
      }

      return insertedCount;
    });

    logger.info(
      {
        workspaceId,
        sourceId: source.id,
        totalChunks: totalInserted,
        durationMs: parsed.executionDurationMs,
      },
      "Source ingestion completed",
    );

    return {
      sourceId: source.id,
      status: "ready",
      deduplicated: false,
      totalChunks: totalInserted,
      totalTokens,
    };
  } catch (error) {
    const errMsg =
      error instanceof Error ? error.message : "Source ingestion failed";
    if (error instanceof LeaseLostError || input.signal?.aborted) {
      // Abandoned (deadline or lost lease): whoever abandoned it releases or
      // owns the job and the source now, so this attempt writes nothing.
      logger.warn(
        { workspaceId, sourceId: source.id, jobId: input.jobId },
        "Ingestion job lease lost; discarding this attempt",
      );
      return {
        sourceId: source.id,
        status: "failed",
        deduplicated: false,
        totalChunks: 0,
        totalTokens: 0,
        errorMessage: errMsg,
      };
    }
    await markFailed(
      source.id,
      input.jobId,
      errMsg,
      // A workspace gate's refusal does not go away on its own: no retries.
      retryOnFailure && !(error instanceof IngestionRefusedError),
      wasAlreadyReady,
      input.leaseAttempt,
      workspaceId,
    );
    return {
      sourceId: source.id,
      status: "failed",
      deduplicated: false,
      totalChunks: 0,
      totalTokens: 0,
      errorMessage: errMsg,
    };
  }
}

async function markFailed(
  sourceId: string | null,
  jobId: string | undefined,
  errorMessage: string,
  retryOnFailure = false,
  preserveReadyStatus = false,
  leaseAttempt?: number,
  workspaceId?: string,
): Promise<boolean> {
  const sourceCond = and(
    eq(dataSource.id, sourceId ?? ""),
    workspaceId ? eq(dataSource.workspaceId, workspaceId) : undefined,
  );
  if (jobId) {
    const leaseCond =
      leaseAttempt === undefined
        ? undefined
        : and(
            eq(ingestionJob.status, "processing"),
            eq(ingestionJob.attempts, leaseAttempt),
          );
    // Job and source move together, so an exit in between cannot leave a
    // terminal job with a source stuck in "indexing".
    return db.transaction(async (tx) => {
      // A run stuck holding the job row must not block this forever.
      if (leaseAttempt !== undefined) {
        await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      }
      const [job] = await tx
        .select({ attempts: ingestionJob.attempts })
        .from(ingestionJob)
        .where(and(eq(ingestionJob.id, jobId), leaseCond))
        .for("update");
      // A reclaimed job belongs to the newer attempt; leave it alone.
      if (leaseAttempt !== undefined && !job) return false;

      const canRetry =
        retryOnFailure && job !== undefined && job.attempts < MAX_ATTEMPTS;

      await tx
        .update(ingestionJob)
        .set({
          status: canRetry ? "queued" : "failed",
          errorMessage,
          // The database clock, like the source's updatedAt it is compared
          // with (see isRefreshFailed).
          completedAt: canRetry ? null : dbClockUtc(),
          heartbeatAt: null,
          // A retry still needs the inline text; a final failure does not.
          ...(canRetry ? {} : { payload: null }),
          nextAttemptAt: canRetry
            ? new Date(Date.now() + retryDelayMs(job.attempts))
            : null,
        })
        .where(eq(ingestionJob.id, jobId));

      // A source that was ready keeps serving its previous chunks.
      await tx
        .update(dataSource)
        .set({ status: canRetry ? "pending" : "failed" })
        .where(
          and(
            sourceCond,
            preserveReadyStatus ? ne(dataSource.status, "ready") : undefined,
          ),
        );
      return true;
    });
  }

  if (!preserveReadyStatus && sourceId) {
    await db
      .update(dataSource)
      .set({ status: "failed" })
      .where(eq(dataSource.id, sourceId));
  }
  return true;
}

export async function claimAndProcessNextJob(
  deps: IndexerDependencies = {},
  options: {
    workspaceId?: string;
    heartbeatIntervalMs?: number;
    maxAttemptMs?: number;
    /** Worker shutdown: a job claimed after it fired is handed back. */
    signal?: AbortSignal;
  } = {},
): Promise<IngestionOutcome | null> {
  const workspaceFilter = options.workspaceId
    ? sql`AND workspace_id = ${assertWorkspaceId(options.workspaceId)}`
    : sql``;
  // Timestamps are written from JS as UTC; compare against the same clock.
  const now = new Date();

  const claimed = await db.transaction(async (tx) => {
    const rawRows = await tx.execute(sql`
      SELECT id, workspace_id, source_id, agent_id, type, payload, attempts
      FROM ingestion_job
      WHERE status = 'queued' AND attempts < ${MAX_ATTEMPTS} ${workspaceFilter}
        AND (next_attempt_at IS NULL OR next_attempt_at <= ${now.toISOString()}::timestamp)
        -- An agent's migration and the reading of one of its sources never
        -- run together (the source would keep the old model's vectors).
        AND NOT EXISTS (
          SELECT 1
          FROM ingestion_job AS other
          LEFT JOIN data_source AS other_source ON other_source.id = other.source_id
          WHERE other.status = 'processing'
            AND (other.type = 'migrate') <> (ingestion_job.type = 'migrate')
            AND COALESCE(other.agent_id, other_source.agent_id) = COALESCE(
              ingestion_job.agent_id,
              (SELECT s.agent_id FROM data_source AS s WHERE s.id = ingestion_job.source_id)
            )
        )
      ORDER BY created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    `);

    const rows = z.array(claimedJobRowSchema).parse(rawRows);
    const job = rows[0];
    if (!job) return null;

    await tx
      .update(ingestionJob)
      .set({
        status: "processing",
        attempts: job.attempts + 1,
        startedAt: now,
        heartbeatAt: now,
        nextAttemptAt: null,
      })
      .where(eq(ingestionJob.id, job.id));

    return job;
  });

  if (!claimed) return null;

  if (options.signal?.aborted) {
    // Shutdown began while the claim ran: hand the job back untouched (no
    // attempt used, no backoff) instead of starting work we cannot finish.
    await db
      .update(ingestionJob)
      .set({
        status: "queued",
        attempts: claimed.attempts,
        startedAt: null,
        heartbeatAt: null,
      })
      .where(
        and(
          eq(ingestionJob.id, claimed.id),
          eq(ingestionJob.status, "processing"),
          eq(ingestionJob.attempts, claimed.attempts + 1),
        ),
      );
    return null;
  }

  const leaseAttempt = claimed.attempts + 1;
  const abandon = new AbortController();

  // Keep the lease fresh so the reaper never requeues a job that is still
  // running, however long it takes. A renewal that matches no row means the
  // lease is gone: abandon the attempt so it starts no more billable work.
  // One renewal at a time, each with a bounded lock wait, so a held job row
  // can never pile heartbeats up in the shared pool.
  let renewing = false;
  const heartbeat = setInterval(() => {
    if (renewing) return;
    renewing = true;
    db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      return tx
        .update(ingestionJob)
        .set({ heartbeatAt: new Date() })
        .where(
          and(
            eq(ingestionJob.id, claimed.id),
            eq(ingestionJob.status, "processing"),
            // A reaped and reclaimed job belongs to the newer attempt.
            eq(ingestionJob.attempts, leaseAttempt),
          ),
        )
        .returning({ id: ingestionJob.id });
    })
      .then((renewed) => {
        if (renewed.length === 0) abandon.abort();
        return renewed.length;
      })
      .catch((error: unknown) => {
        logger.warn(
          {
            jobId: claimed.id,
            errorName: error instanceof Error ? error.name : "Error",
          },
          "Ingestion job heartbeat failed",
        );
      })
      .finally(() => {
        renewing = false;
      });
  }, options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS);

  const attempt = runClaimedJob(claimed, leaseAttempt, abandon.signal, deps);
  // A hung parser or storage read must not hold the lease (and this worker)
  // forever: past the deadline the attempt is released for a retry, and the
  // lease fence keeps the abandoned run from writing if it ever wakes up.
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"timeout">((resolve) => {
    deadlineTimer = setTimeout(() => {
      abandon.abort();
      resolve("timeout");
    }, options.maxAttemptMs ?? DEFAULT_MAX_ATTEMPT_MS);
  });
  try {
    const result = await Promise.race([attempt, deadline]);
    if (result !== "timeout") return result;

    attempt.catch(() => undefined);
    const errorMessage = "Ingestion attempt exceeded its time limit";
    logger.error(
      { jobId: claimed.id, sourceId: claimed.source_id },
      errorMessage,
    );
    try {
      const released = await markFailed(
        claimed.source_id,
        claimed.id,
        errorMessage,
        true,
        true,
        leaseAttempt,
        claimed.workspace_id,
      );
      if (!released) {
        // The attempt committed just before the deadline: report its result.
        const [job] = await db
          .select({ status: ingestionJob.status })
          .from(ingestionJob)
          .where(
            and(
              eq(ingestionJob.id, claimed.id),
              eq(ingestionJob.attempts, leaseAttempt),
            ),
          );
        if (job?.status === "completed") return await attempt;
      }
    } catch (error) {
      // The heartbeat stops below, so the reaper takes the job instead.
      logger.error(
        {
          jobId: claimed.id,
          errorName: error instanceof Error ? error.name : "Error",
        },
        "Releasing a timed-out ingestion attempt failed",
      );
    }
    return {
      sourceId: claimed.source_id,
      status: "failed",
      deduplicated: false,
      totalChunks: 0,
      totalTokens: 0,
      errorMessage,
    };
  } finally {
    clearTimeout(deadlineTimer);
    clearInterval(heartbeat);
    if (claimed.source_id) await drainResyncRequestOf(claimed.source_id);
  }
}

/**
 * A product change the store reported while this run read it waits in
 * `salla_resync_request`: once the run ended it is queued now, instead of
 * on the next scheduler tick (which would pick it up all the same).
 */
async function drainResyncRequestOf(sourceId: string): Promise<void> {
  try {
    const { drainSallaResyncRequests } = await import("./schedule");
    await drainSallaResyncRequests({ sourceId });
  } catch (error) {
    logger.error(
      { sourceId, errorName: error instanceof Error ? error.name : "Error" },
      "Queueing a Salla re-sync after a run failed",
    );
  }
}

/** Runs one claimed job by its type. */
async function runClaimedJob(
  claimed: ClaimedJob,
  leaseAttempt: number,
  signal: AbortSignal,
  deps: IndexerDependencies,
): Promise<IngestionOutcome> {
  if (claimed.type === "migrate") {
    return runMigrateJob(claimed, leaseAttempt, signal, deps);
  }
  const lease = {
    jobId: claimed.id,
    workspaceId: claimed.workspace_id,
    leaseAttempt,
    signal,
  };
  const inline =
    claimed.type === "inline"
      ? inlineJobPayloadSchema.safeParse(claimed.payload)
      : undefined;
  if (!claimed.source_id || inline?.success === false) {
    const errorMessage = "Ingestion job has nothing to read";
    await markFailed(
      claimed.source_id,
      claimed.id,
      errorMessage,
      false,
      true,
      leaseAttempt,
      claimed.workspace_id,
    );
    return failedOutcome(claimed.source_id, errorMessage);
  }
  const fileBuffer = inline?.data
    ? Buffer.from(inline.data.content, "utf8")
    : undefined;
  return processSourceIngestion(
    {
      sourceId: claimed.source_id,
      ...lease,
      retryOnFailure: true,
      ...(inline?.data && fileBuffer
        ? {
            fileBuffer,
            checkStorage: true,
            overrideMeta: {
              name: inline.data.name,
              type: inline.data.type,
              contentType: inline.data.contentType,
              sizeBytes: fileBuffer.byteLength,
            },
          }
        : {}),
    },
    deps,
  );
}

function isUniqueViolation(error: unknown): boolean {
  const cause =
    error instanceof Error && error.cause !== undefined ? error.cause : error;
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    cause.code === "23505"
  );
}

function failedOutcome(
  sourceId: string | null,
  errorMessage: string,
): IngestionOutcome {
  return {
    sourceId,
    status: "failed",
    deduplicated: false,
    totalChunks: 0,
    totalTokens: 0,
    errorMessage,
  };
}

/**
 * An agent's embedding migration under the same lease as any job: each batch
 * first checks the lease and today's spend cap, and the final swap commits
 * only while this attempt still owns the job.
 */
async function runMigrateJob(
  claimed: ClaimedJob,
  leaseAttempt: number,
  signal: AbortSignal,
  deps: IndexerDependencies,
): Promise<IngestionOutcome> {
  const lease = {
    jobId: claimed.id,
    workspaceId: claimed.workspace_id,
    leaseAttempt,
    signal,
  };
  const payload = migrateJobPayloadSchema.safeParse(claimed.payload);
  const agentId = claimed.agent_id;
  if (!payload.success || !agentId) {
    const errorMessage = "Migration job has no target";
    await markFailed(null, claimed.id, errorMessage, false, true, leaseAttempt);
    return failedOutcome(null, errorMessage);
  }
  try {
    const migration = await migrateAgentEmbeddings(
      {
        jobId: claimed.id,
        workspaceId: claimed.workspace_id,
        agentId,
        ...payload.data,
      },
      { embedder: deps.embedder },
      {
        beforeBatch: async () => {
          await assertLeaseLive(lease);
          await assertWorkspaceCanIngest({
            workspaceId: claimed.workspace_id,
            agentId,
            spend: true,
          });
        },
        transaction: (writes) => leasedTransaction(lease, writes),
      },
    );
    return {
      sourceId: null,
      status: "ready",
      deduplicated: false,
      totalChunks: migration.migratedChunks,
      totalTokens: 0,
    };
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Embedding migration failed";
    if (error instanceof LeaseLostError || signal.aborted) {
      // Whoever abandoned the attempt owns the job now.
      return failedOutcome(null, errorMessage);
    }
    // A refused target or a reached spend cap does not change on a retry; a
    // source that changed meanwhile, or a provider error, may.
    const permanent =
      error instanceof IngestionRefusedError ||
      (error instanceof HttpException &&
        error.code !== "knowledge.concurrent_modification");
    await markFailed(
      null,
      claimed.id,
      errorMessage,
      !permanent,
      true,
      leaseAttempt,
      claimed.workspace_id,
    );
    // Staged vectors of a job that will not run again are removed by the
    // reaper (deleteFinishedMigrationStage), whichever way the job ended.
    return failedOutcome(null, errorMessage);
  }
}

export async function ingestInlineKnowledgeSource(input: {
  workspaceId: string;
  agentId: string;
  sourceId?: string;
  type: "text" | "qa" | "file" | "url";
  name: string;
  contentType: string;
  content: string;
  syncSchedule?: "manual" | "hourly" | "daily" | "weekly";
  extraMetadata?: Record<string, unknown>;
  deleteOnFailure?: boolean;
  maxSourcesLimit?: number;
}) {
  const workspaceId = assertWorkspaceId(input.workspaceId);
  const contentBuffer = Buffer.from(input.content, "utf8");
  const incomingHash = createHash("sha256").update(contentBuffer).digest("hex");

  let targetSourceId: string;
  let statusCode: 200 | 201 = 201;
  let overrideMeta: SourceOverrideMetadata | undefined;

  if (input.sourceId) {
    const [existing] = await db
      .select()
      .from(dataSource)
      .where(
        and(
          eq(dataSource.id, input.sourceId),
          eq(dataSource.workspaceId, workspaceId),
          eq(dataSource.agentId, input.agentId),
        ),
      )
      .limit(1);

    if (!existing) {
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
          eq(ingestionJob.sourceId, existing.id),
          inArray(ingestionJob.status, ["queued", "processing"]),
        ),
      )
      .limit(1);

    if (existing.status === "indexing" || activeJob) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "knowledge.already_indexing",
        message: "Source is already indexing",
      });
    }

    overrideMeta = {
      name: input.name,
      type: input.type,
      contentType: input.contentType,
      sizeBytes: contentBuffer.byteLength,
    };
    targetSourceId = existing.id;
    statusCode = 200;
  } else {
    const existingSources = await db
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(
        and(
          eq(dataSource.workspaceId, workspaceId),
          eq(dataSource.agentId, input.agentId),
        ),
      );

    const sourceLimit = input.maxSourcesLimit ?? MAX_SOURCES_PER_AGENT;
    if (existingSources.length >= sourceLimit) {
      throw new HttpException(HttpStatusCode.BAD_REQUEST, {
        code: "knowledge.source_limit_reached",
        message: `Maximum ${sourceLimit} sources per agent for current plan`,
      });
    }

    targetSourceId = generateId();
    const placeholderHash = createHash("sha256")
      .update(`${workspaceId}:${targetSourceId}:${incomingHash}`)
      .digest("hex");

    // Under the agent's source lock, so an embedding migration's swap
    // cannot run between reading the model and saving the source.
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`knowledge-sources:${input.agentId}`}))`,
      );
      const inheritedModel = await agentEmbeddingModel(
        workspaceId,
        input.agentId,
      );
      await tx.insert(dataSource).values({
        id: targetSourceId,
        workspaceId,
        agentId: input.agentId,
        type: input.type,
        name: input.name,
        status: "pending",
        ...(inheritedModel ? { embeddingModel: inheritedModel } : {}),
        contentHash: placeholderHash,
        syncSchedule: input.syncSchedule,
        metadata: {
          contentType: input.contentType,
          sizeBytes: contentBuffer.byteLength,
          inline: true,
          ...input.extraMetadata,
        },
      });
    });
  }

  const [job] = await db
    .insert(ingestionJob)
    .values({
      workspaceId,
      sourceId: targetSourceId,
      idempotencyKey: `${targetSourceId}:${incomingHash}`,
      status: "processing",
      attempts: 1,
      startedAt: new Date(),
    })
    .returning()
    .catch((error: unknown) => {
      // Another run of the source started since the check above: the
      // one-active-job index refuses this one.
      if (isUniqueViolation(error)) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "knowledge.already_indexing",
          message: "Source is already indexing",
        });
      }
      throw error;
    });

  const outcome = await processSourceIngestion({
    workspaceId,
    sourceId: targetSourceId,
    jobId: job?.id,
    fileBuffer: contentBuffer,
    retryOnFailure: false,
    overrideMeta,
  });

  if (input.deleteOnFailure && !input.sourceId && outcome.status !== "ready") {
    await db.delete(dataSource).where(eq(dataSource.id, targetSourceId));
  }

  return {
    sourceId: targetSourceId,
    jobId: job?.id,
    statusCode,
    outcome,
  };
}

/** Whether a source's vectors were embedded with chunk context (#623). */
function hasChunkContextMark(
  metadata: Record<string, unknown> | null | undefined,
): boolean {
  return metadata?.chunkContext === true;
}

/** The metadata with the chunk-context mark set, or removed when off. */
function markChunkContext<T extends Record<string, unknown> | null | undefined>(
  metadata: T,
  on: boolean,
): T | Record<string, unknown> {
  if (on) return { ...metadata, chunkContext: true };
  if (!metadata || !("chunkContext" in metadata)) return metadata;
  const { chunkContext: _dropped, ...rest } = metadata;
  return rest;
}
