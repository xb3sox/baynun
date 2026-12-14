import * as z from "zod";

import { api } from "~/lib/api/client";

import { ApiError, toApiError } from "./api-error";
import { sourceStatus } from "./knowledge";

import type { SyncSchedule } from "./knowledge";
import type { KnowledgeUploadType } from "@workspace/shared/constants";

/** Typed calls to the agent's `/sources` API. Failures throw `ApiError`. */

export const sourceSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  status: z.string(),
  totalChunks: z.number(),
  totalTokens: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** When the source was last read successfully; null until its first reading. */
  lastSyncedAt: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  lastError: z.string().nullable().optional(),
  /** The latest run (a ready source keeps "ready" while a refresh runs or after it fails). */
  latestJob: z
    .object({ status: z.string(), error: z.string().nullable() })
    .nullable()
    .optional(),
  /**
   * The server's verdict: the latest run failed and nothing changed the
   * source since, so it still serves its previous reading.
   */
  refreshFailed: z.boolean().optional(),
  /** Set for uploaded files; a crawled website has none. */
  storagePath: z.string().nullable().optional(),
  /** manual, hourly, daily or weekly; null is manual. */
  syncSchedule: z.string().nullable().optional(),
  /** When the scheduler next reads a website again; null if not scheduled. */
  nextSyncAt: z.string().nullable().optional(),
  /** A ready pasted article or Q&A set: can be shown in the help center. */
  publishable: z.boolean().optional(),
  /** Its help center address; kept while hidden so the link comes back. */
  publicSlug: z.string().nullable().optional(),
  /** Set while it is shown in the workspace help center. */
  publishedAt: z.string().nullable().optional(),
});

export type KnowledgeSource = z.infer<typeof sourceSchema>;

const singleSourceSchema = z.object({
  source: sourceSchema,
  /** The source's latest ingestion job. */
  job: z
    .object({
      id: z.string(),
      status: z.string(),
      error: z.string().nullable(),
    })
    .nullable()
    .optional(),
  /** A newer run of the source started after the asked-for job. */
  superseded: z.boolean().optional(),
});

/** Crawl, inline and process only queue the work; the worker does it. */
const queuedSchema = z.object({ sourceId: z.string(), jobId: z.string() });

const uploadUrlSchema = z.object({
  sourceId: z.string(),
  uploadUrl: z.string().url(),
});

export const sourcesKey = (orgId: string, agentId: string) =>
  ["sources", orgId, agentId] as const;

const base = (orgId: string, agentId: string) =>
  `/api/organizations/${orgId}/agents/${agentId}/sources`;

const json = {
  credentials: "include",
  headers: { "content-type": "application/json" },
} as const;

/** The agent's sources, through the typed API client (#97). */
export async function fetchSources(orgId: string, agentId: string) {
  const res = await api.organizations[":id"].agents[":agentId"].sources.$get({
    param: { id: orgId, agentId },
  });
  if (!res.ok) throw await toApiError(res);
  return (await res.json()).sources;
}

/** One raw status request; use fetchSourceStatus, which retries. */
async function requestSourceStatus(
  orgId: string,
  agentId: string,
  sourceId: string,
  options: { jobId?: string; signal?: AbortSignal } = {},
) {
  const query = options.jobId
    ? `?${new URLSearchParams({ jobId: options.jobId })}`
    : "";
  const res = await fetch(`${base(orgId, agentId)}/${sourceId}${query}`, {
    credentials: "include",
    signal: options.signal,
  });
  if (!res.ok) throw await toApiError(res);
  return singleSourceSchema.parse(await res.json());
}

const WAIT_DELAYS_MS = [1_000, 2_000, 3_000, 5_000] as const;

const waitFor = (attempt: number) =>
  WAIT_DELAYS_MS[Math.min(attempt, WAIT_DELAYS_MS.length - 1)] ?? 5_000;

/**
 * The one way to read a source's status (every status request in this file
 * goes through it). A dropped connection or a 5xx says nothing about the
 * source: it asks again with backoff. A 4xx (source deleted, access removed)
 * and an abort end it.
 */
export async function fetchSourceStatus(
  orgId: string,
  agentId: string,
  sourceId: string,
  options: { jobId?: string; signal?: AbortSignal } = {},
) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await requestSourceStatus(orgId, agentId, sourceId, options);
    } catch (error) {
      const transient =
        !options.signal?.aborted &&
        (!(error instanceof ApiError) || error.status >= 500);
      if (!transient) throw error;
      await delay(waitFor(attempt), options.signal);
    }
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Asks for the source until the worker has finished the queued job, and
 * throws ApiError 422 with the failure reason unless it completed. The job,
 * not the source, decides: a source being read again stays "ready" while it
 * runs. A queued job keeps being waited on (the worker retries with backoff).
 * `superseded`: the job ended but a newer run of the source started since,
 * so the source shows that run's reading, not this job's result.
 */
export async function waitForJob(
  orgId: string,
  agentId: string,
  queued: { sourceId: string; jobId: string },
  signal?: AbortSignal,
): Promise<{ source: KnowledgeSource; superseded: boolean }> {
  for (let attempt = 0; ; attempt += 1) {
    const state = await fetchSourceStatus(orgId, agentId, queued.sourceId, {
      jobId: queued.jobId,
      signal,
    });
    const { source, job } = state;
    const ended = job?.status === "completed" || job?.status === "failed";
    if (ended && state.superseded) return { source, superseded: true };
    if (job) {
      if (job.status === "completed") return { source, superseded: false };
      if (job.status === "failed") {
        throw new ApiError(422, undefined, job.error ?? "");
      }
    } else if (sourceStatus(source.status) !== "processing") {
      // The job no longer exists: the source shows where things ended.
      if (source.status === "ready") return { source, superseded: false };
      throw new ApiError(422, undefined, source.lastError ?? "");
    }
    await delay(waitFor(attempt), signal);
  }
}

function metaValue(source: KnowledgeSource, key: string): unknown {
  return source.metadata?.[key];
}

export type CrawlResult =
  | {
      superseded: false;
      pagesCount: number;
      skippedCount: number;
      siteTitle: string | null;
    }
  /** A newer reading of the site took over: this one has no result to show. */
  | { superseded: true };

/** Queues a website reading and waits until the worker has read it. */
export async function crawlWebsite(
  orgId: string,
  agentId: string,
  url: string,
  signal?: AbortSignal,
): Promise<CrawlResult> {
  const res = await fetch(`${base(orgId, agentId)}/crawl`, {
    ...json,
    method: "POST",
    body: JSON.stringify({ url }),
    signal,
  });
  if (!res.ok) throw await toApiError(res);
  const queued = queuedSchema.parse(await res.json());
  const { source, superseded } = await waitForJob(
    orgId,
    agentId,
    queued,
    signal,
  );
  if (superseded) return { superseded: true };
  const pagesCount = metaValue(source, "pagesCount");
  const skippedCount = metaValue(source, "skippedCount");
  const siteTitle = metaValue(source, "siteTitle");
  return {
    superseded: false,
    pagesCount: typeof pagesCount === "number" ? pagesCount : 0,
    skippedCount: typeof skippedCount === "number" ? skippedCount : 0,
    siteTitle: typeof siteTitle === "string" ? siteTitle : null,
  };
}

export interface InlineSourceInput {
  name: string;
  type: "text" | "qa";
  contentType: "text/plain" | "application/x-qa+json";
  content: string;
}

/**
 * Adds a text or Q&A source and waits until the worker has indexed it. A
 * failed indexing throws ApiError 422 with the reason; the half-made source is
 * removed so a corrected resubmit does not leave a failed copy behind.
 */
export async function addInlineSource(
  orgId: string,
  agentId: string,
  input: InlineSourceInput,
) {
  const res = await fetch(`${base(orgId, agentId)}/inline`, {
    ...json,
    method: "POST",
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await toApiError(res);
  const queued = queuedSchema.parse(await res.json());
  try {
    await waitForJob(orgId, agentId, queued);
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) {
      await deleteSource(orgId, agentId, queued.sourceId).catch(
        () => undefined,
      );
    }
    throw error;
  }
}

const qaPairsSchema = z.object({
  pairs: z.array(z.object({ question: z.string(), answer: z.string() })),
});

export type QaPair = z.infer<typeof qaPairsSchema>["pairs"][number];

/** Under `sourcesKey`, so refreshing the list refreshes an open edit too. */
export const qaPairsKey = (orgId: string, agentId: string, sourceId: string) =>
  [...sourcesKey(orgId, agentId), sourceId, "qa"] as const;

/** A Q&A set's pairs, in order, for the edit form. */
export async function fetchQaPairs(
  orgId: string,
  agentId: string,
  sourceId: string,
) {
  const res = await fetch(`${base(orgId, agentId)}/${sourceId}/qa`, {
    credentials: "include",
  });
  if (!res.ok) throw await toApiError(res);
  return qaPairsSchema.parse(await res.json()).pairs;
}

/**
 * Replaces a Q&A set's pairs. The API indexes the new set before it answers:
 * 422 with the reason when that failed (the previous set keeps serving).
 */
export async function updateQaSource(
  orgId: string,
  agentId: string,
  sourceId: string,
  content: string,
) {
  const res = await fetch(`${base(orgId, agentId)}/${sourceId}/resync`, {
    ...json,
    method: "POST",
    body: JSON.stringify({ content }),
  });
  if (!res.ok) throw await toApiError(res);
}

export async function requestUpload(
  orgId: string,
  agentId: string,
  file: { name: string; size: number; contentType: KnowledgeUploadType },
) {
  const res = await fetch(`${base(orgId, agentId)}/upload-url`, {
    ...json,
    method: "POST",
    body: JSON.stringify({
      filename: file.name,
      contentType: file.contentType,
      sizeBytes: file.size,
    }),
  });
  if (!res.ok) throw await toApiError(res);
  return uploadUrlSchema.parse(await res.json());
}

/** A PUT to the storage URL that did not succeed. */
export class StorageUploadError extends Error {
  constructor(readonly status: number) {
    super(`Upload failed (${status})`);
    this.name = "StorageUploadError";
  }
}

/**
 * Uploads with XMLHttpRequest because `fetch` cannot report upload progress.
 * Aborting the signal cancels the transfer and rejects with an AbortError.
 */
export function putFile(
  url: string,
  file: File,
  contentType: string,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(canceledUpload());
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    const settle = (finish: () => void) => {
      signal.removeEventListener("abort", onAbort);
      finish();
    };

    xhr.open("PUT", url);
    xhr.setRequestHeader("content-type", contentType);
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        onProgress((event.loaded / event.total) * 100);
      }
    });
    xhr.addEventListener("load", () =>
      settle(() => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new StorageUploadError(xhr.status));
      }),
    );
    xhr.addEventListener("error", () =>
      settle(() => reject(new TypeError("Network error while uploading"))),
    );
    xhr.addEventListener("abort", () => settle(() => reject(canceledUpload())));
    xhr.send(file);
  });
}

const canceledUpload = () => new DOMException("Upload canceled", "AbortError");

/** Queues a source to be read again (a retry); answers right away. */
export async function requestProcessing(
  orgId: string,
  agentId: string,
  sourceId: string,
  signal?: AbortSignal,
) {
  const res = await fetch(`${base(orgId, agentId)}/${sourceId}/process`, {
    method: "POST",
    credentials: "include",
    signal,
  });
  if (!res.ok) throw await toApiError(res);
  return queuedSchema.parse(await res.json());
}

/** Queues an uploaded file and waits until the worker has indexed it. */
export async function processSource(
  orgId: string,
  agentId: string,
  sourceId: string,
  signal?: AbortSignal,
) {
  // A source that is already queued answers with that run's job.
  let target = await requestProcessing(orgId, agentId, sourceId, signal);
  // A newer run (a retry from another tab) took over: its outcome is the
  // file's outcome, so wait on that run instead.
  for (;;) {
    const { superseded } = await waitForJob(orgId, agentId, target, signal);
    if (!superseded) return;
    const { job } = await fetchSourceStatus(orgId, agentId, sourceId, {
      signal,
    });
    if (!job || job.id === target.jobId) return;
    target = { sourceId, jobId: job.id };
  }
}

/**
 * Sets how often a website is read again. A plan without scheduled re-sync
 * is refused with 403 `billing.scheduled_resync_required`.
 */
export async function updateSourceSchedule(
  orgId: string,
  agentId: string,
  sourceId: string,
  syncSchedule: SyncSchedule,
) {
  const res = await fetch(`${base(orgId, agentId)}/${sourceId}/schedule`, {
    ...json,
    method: "PATCH",
    body: JSON.stringify({ syncSchedule }),
  });
  if (!res.ok) throw await toApiError(res);
}

export async function deleteSource(
  orgId: string,
  agentId: string,
  sourceId: string,
) {
  const res = await fetch(`${base(orgId, agentId)}/${sourceId}`, {
    method: "DELETE",
    credentials: "include",
  });
  if (!res.ok) throw await toApiError(res);
}

/** Shows the source in the workspace help center, or hides it (#520). */
export async function setSourcePublished(
  orgId: string,
  agentId: string,
  sourceId: string,
  published: boolean,
) {
  const res = await fetch(`${base(orgId, agentId)}/${sourceId}/publish`, {
    ...json,
    method: "PATCH",
    body: JSON.stringify({ published }),
  });
  if (!res.ok) throw await toApiError(res);
}
