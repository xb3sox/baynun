import {
  KNOWLEDGE_MAX_FILE_BYTES,
  KNOWLEDGE_MAX_INLINE_CHARS,
  KNOWLEDGE_QA_MAX_PAIR_CHARS,
  KNOWLEDGE_UPLOAD_EXTENSIONS,
  KNOWLEDGE_UPLOAD_TYPES,
} from "@workspace/shared/constants";

import { normalizeSearchText } from "~/modules/common/records/normalize-search-text";

import { canonicalSeedUrl } from "./create-flow";

import type { KnowledgeUploadType } from "@workspace/shared/constants";

/**
 * Pure helpers for the knowledge page: which files the server accepts, how a
 * stored source maps to a status, when to poll, and how Q&A pairs become the
 * JSON the API stores. The accepted types and limits come from
 * `@workspace/shared/constants`, the same values the router validates with.
 */

export const SOURCE_TABS = [
  "website",
  "files",
  "text",
  "qa",
  "apps",
  "pack",
] as const;
export type SourceTab = (typeof SOURCE_TABS)[number];

/** `?add=files` opens the sheet on that tab; any other value opens the first. */
export function parseAddParam(raw: string | null): SourceTab | null {
  if (raw === null) return null;
  return SOURCE_TABS.find((tab) => tab === raw) ?? SOURCE_TABS[0];
}

/** The value for the file input's `accept` attribute. */
export const KNOWLEDGE_FILE_ACCEPT = KNOWLEDGE_UPLOAD_TYPES.flatMap(
  (type) => KNOWLEDGE_UPLOAD_EXTENSIONS[type],
).join(",");

/** For the hint under the drop zone: ["PDF", "TXT", "MD", "CSV", "JSON"]. */
export const KNOWLEDGE_FILE_LABELS = KNOWLEDGE_UPLOAD_TYPES.map((type) =>
  (KNOWLEDGE_UPLOAD_EXTENSIONS[type][0] ?? "").slice(1).toUpperCase(),
);

export type FileCheck =
  | { ok: true; contentType: KnowledgeUploadType }
  | { ok: false; reason: "type" | "size" | "empty" };

/**
 * The extension decides the type (browsers misreport .md and .csv); the
 * browser's MIME type is only the fallback for a file with no known extension.
 */
export function checkKnowledgeFile(file: {
  name: string;
  size: number;
  type?: string;
}): FileCheck {
  const name = file.name.toLowerCase();
  const byExtension = KNOWLEDGE_UPLOAD_TYPES.find((type) =>
    KNOWLEDGE_UPLOAD_EXTENSIONS[type].some((extension) =>
      name.endsWith(extension),
    ),
  );
  const contentType =
    byExtension ??
    KNOWLEDGE_UPLOAD_TYPES.find((type) => type === file.type?.toLowerCase());
  if (!contentType) return { ok: false, reason: "type" };
  if (file.size <= 0) return { ok: false, reason: "empty" };
  if (file.size > KNOWLEDGE_MAX_FILE_BYTES) {
    return { ok: false, reason: "size" };
  }
  return { ok: true, contentType };
}

export type SourceKind = "file" | "url" | "text" | "qa";

export function sourceKind(type: string): SourceKind {
  return type === "file" || type === "url" || type === "qa" ? type : "text";
}

/** What a source is called: a synced store is not just "a website". */
export type SourceOrigin =
  | SourceKind
  | "salla"
  | "zid"
  | "notion"
  | "googleDrive";

/** What a source is called on screen: a website without "https://". */
export function sourceTitle(source: { name: string; type: string }): string {
  return sourceKind(source.type) === "url"
    ? source.name.replace(/^https?:\/\//i, "").replace(/\/$/, "")
    : source.name;
}

/** `metadata.integration`, as the API writes it. */
const INTEGRATION_ORIGINS: ReadonlyMap<unknown, SourceOrigin> = new Map([
  ["salla", "salla"],
  ["zid", "zid"],
  ["notion", "notion"],
  ["google_drive", "googleDrive"],
]);

export function sourceOrigin(source: {
  type: string;
  metadata: Record<string, unknown> | null;
}): SourceOrigin {
  return (
    INTEGRATION_ORIGINS.get(source.metadata?.integration) ??
    sourceKind(source.type)
  );
}

export const SOURCE_KINDS = ["url", "file", "text", "qa"] as const;
export type SourceKindFilter = SourceKind | "all";

/** The Knowledge list's search box and type filter. */
export function filterSources<T extends { name: string; type: string }>(
  sources: readonly T[],
  { query, kind }: { query: string; kind: SourceKindFilter },
): T[] {
  const needle = normalizeSearchText(query);
  return sources.filter(
    (source) =>
      (kind === "all" || sourceKind(source.type) === kind) &&
      (!needle || normalizeSearchText(source.name).includes(needle)),
  );
}

export type KnowledgeFreshness =
  | { kind: "empty" }
  | { kind: "pending" }
  | { kind: "failed" }
  | { kind: "synced"; at: string };

/**
 * How current the agent's knowledge is: when a ready source was last read.
 * `updatedAt` moves on any edit (e.g. a schedule change), so only
 * `lastSyncedAt` counts; a ready source without one falls back to when it
 * was added.
 */
export function knowledgeFreshness(
  sources: readonly {
    status: string;
    createdAt: string;
    lastSyncedAt?: string | null;
  }[],
): KnowledgeFreshness {
  if (sources.length === 0) return { kind: "empty" };
  let latest: string | null = null;
  for (const source of sources) {
    if (source.status !== "ready") continue;
    const at = source.lastSyncedAt ?? source.createdAt;
    if (!latest || Date.parse(at) > Date.parse(latest)) latest = at;
  }
  if (latest) return { kind: "synced", at: latest };
  return sources.every((source) => source.status === "failed")
    ? { kind: "failed" }
    : { kind: "pending" };
}

export type SourceStatus = "processing" | "ready" | "failed";

/** The API's pending and indexing both mean "not finished yet". */
export function sourceStatus(status: string): SourceStatus {
  if (status === "ready") return "ready";
  if (status === "failed") return "failed";
  return "processing";
}

export interface KnowledgeSummary {
  ready: number;
  processing: number;
  failed: number;
}

/** How much the agent can answer from right now, across every source type. */
export function summarizeKnowledge(
  sources: readonly { status: string }[],
): KnowledgeSummary {
  const summary: KnowledgeSummary = { ready: 0, processing: 0, failed: 0 };
  for (const source of sources) summary[sourceStatus(source.status)] += 1;
  return summary;
}

/**
 * A ready source whose latest run (a refresh) failed. It still serves its
 * previous content, so it stays "ready", but the person should know and be
 * able to try again. The server decides (`refreshFailed`: nothing changed
 * the source since that run); the reason is the run's public sentence, or "".
 */
export function lastRefreshFailure(source: {
  refreshFailed?: boolean;
  latestJob?: { status: string; error: string | null } | null;
}): { reason: string } | null {
  return source.refreshFailed === true
    ? { reason: source.latestJob?.error ?? "" }
    : null;
}

/** The re-sync choices the API accepts (`PATCH /sources/:id/schedule`). */
export const SYNC_SCHEDULES = ["manual", "hourly", "daily", "weekly"] as const;
export type SyncSchedule = (typeof SYNC_SCHEDULES)[number];

/** A stored schedule; none (or an unknown value) means manual. */
export function toSyncSchedule(value: string | null | undefined): SyncSchedule {
  return SYNC_SCHEDULES.find((schedule) => schedule === value) ?? "manual";
}

/** Integrations whose imported pages or files are read again (#513). */
const CONNECTOR_INTEGRATIONS: ReadonlySet<unknown> = new Set([
  "notion",
  "google_drive",
]);

/**
 * Only a crawled website, a synced Salla or Zid store, or a page or file
 * imported from Notion or Google Drive is read again on a schedule (the
 * API's `isRemoteSource`): a stored file never changes, pasted text and Q&A
 * are not kept.
 */
export function isSchedulableSource(source: {
  type: string;
  storagePath?: string | null;
  metadata: Record<string, unknown> | null;
}): boolean {
  if (source.storagePath) return false;
  if (
    typeof source.metadata?.externalId === "string" &&
    CONNECTOR_INTEGRATIONS.has(source.metadata.integration)
  ) {
    return true;
  }
  return (
    source.type === "url" &&
    (typeof source.metadata?.seedUrl === "string" ||
      source.metadata?.integration === "salla" ||
      source.metadata?.integration === "zid")
  );
}

/**
 * The next scheduled refresh as shown: a time still ahead, "pending" when it
 * is due or overdue (e.g. a run was skipped for the spend cap or storage), or
 * null when the source is not scheduled.
 */
export function nextRefresh(
  nextSyncAt: string | null | undefined,
  now: number,
): { kind: "at"; time: Date } | { kind: "pending" } | null {
  if (!nextSyncAt) return null;
  const time = new Date(nextSyncAt);
  if (Number.isNaN(time.getTime())) return null;
  return time.getTime() > now ? { kind: "at", time } : { kind: "pending" };
}

/** A source still "processing" after this long is treated as stuck, not live. */
export const STALE_PROCESSING_MS = 30 * 60_000;

export interface PollableSource {
  status: string;
  updatedAt: string;
  latestJob?: { status: string } | null;
}

/**
 * Work is under way: the source is processing (and not stalled), or a ready
 * source is being read again (it stays "ready" while its new run waits).
 */
function isRunning(source: PollableSource, now: number): boolean {
  if (sourceStatus(source.status) === "processing") {
    return !isStalled(source, now);
  }
  const job = source.latestJob?.status;
  return (
    source.status === "ready" && (job === "queued" || job === "processing")
  );
}

export function isStalled(source: PollableSource, now: number): boolean {
  return (
    sourceStatus(source.status) === "processing" &&
    now - new Date(source.updatedAt).getTime() > STALE_PROCESSING_MS
  );
}

const POLL_DELAYS_MS = [3_000, 5_000, 8_000, 15_000, 30_000] as const;

/**
 * How long to wait before asking again, or false to stop. Only sources that
 * are really processing count; a stalled one would keep the page polling for
 * ever. `attempt` is how many polls in a row found the same set processing,
 * so the wait grows from 3 s to 30 s.
 */
export function nextPollDelay(
  sources: readonly PollableSource[] | undefined,
  attempt: number,
  now: number = Date.now(),
): number | false {
  const active = sources?.some((source) => isRunning(source, now));
  if (!active) return false;
  const index = Math.min(Math.max(attempt, 0), POLL_DELAYS_MS.length - 1);
  return POLL_DELAYS_MS[index] ?? 30_000;
}

/** Same string while the same sources are processing; resets the backoff. */
export function processingKey(
  sources: readonly (PollableSource & { id: string })[] | undefined,
  now: number = Date.now(),
): string {
  return (sources ?? [])
    .filter((source) => isRunning(source, now))
    .map((source) => source.id)
    .join(",");
}

/** True when this site was already read: the crawl API would add a second copy. */
export function findDuplicateWebsite(
  sources: readonly { type: string; name: string }[],
  url: string,
): boolean {
  const wanted = canonicalSeedUrl(url);
  return sources.some((source) => {
    if (source.type !== "url") return false;
    try {
      return canonicalSeedUrl(source.name) === wanted;
    } catch {
      return false;
    }
  });
}

export interface CharCounter {
  count: number;
  max: number;
  over: boolean;
  /** 90% or more of the limit: time to warn. */
  near: boolean;
}

export function charCounter(
  value: string,
  max: number = KNOWLEDGE_MAX_INLINE_CHARS,
): CharCounter {
  const count = value.length;
  return { count, max, over: count > max, near: count >= max * 0.9 };
}

export interface QaPairDraft {
  question: string;
  answer: string;
}

export type QaBuild =
  | { ok: true; content: string; count: number }
  | {
      ok: false;
      reason: "empty" | "incomplete" | "pairTooLong" | "tooLong";
    };

/**
 * Blank pairs are dropped; a pair with only one side filled is an error, since
 * the API rejects the whole source when any item lacks a question or answer.
 */
export function buildQaContent(pairs: readonly QaPairDraft[]): QaBuild {
  const filled: QaPairDraft[] = [];
  for (const pair of pairs) {
    const question = pair.question.trim();
    const answer = pair.answer.trim();
    if (!question && !answer) continue;
    if (!question || !answer) return { ok: false, reason: "incomplete" };
    if (question.length + answer.length > KNOWLEDGE_QA_MAX_PAIR_CHARS) {
      return { ok: false, reason: "pairTooLong" };
    }
    filled.push({ question, answer });
  }
  if (filled.length === 0) return { ok: false, reason: "empty" };
  const content = JSON.stringify(filled);
  if (content.length > KNOWLEDGE_MAX_INLINE_CHARS) {
    return { ok: false, reason: "tooLong" };
  }
  return { ok: true, content, count: filled.length };
}

/** "512 byte" / "820 kB" / "1.5 MB" in the UI language. */
export function formatBytes(bytes: number, locale: string): string {
  const unit =
    bytes >= 1024 * 1024 ? "megabyte" : bytes >= 1024 ? "kilobyte" : "byte";
  const divisor = { megabyte: 1024 * 1024, kilobyte: 1024, byte: 1 }[unit];
  return new Intl.NumberFormat(locale, {
    numberingSystem: "latn",
    style: "unit",
    unit,
    // The short Arabic form of megabyte is initials that few people read.
    unitDisplay: locale.startsWith("ar") ? "long" : "short",
    maximumFractionDigits: unit === "megabyte" ? 1 : 0,
  }).format(bytes / divisor);
}

/**
 * Wraps text that is not in the UI language (a host name, a file name) in
 * Unicode isolates so it keeps its own direction inside an Arabic sentence.
 */
export function isolate(text: string): string {
  return `⁨${text}⁩`;
}

export type ReasonKey =
  | "invalidJson"
  | "invalidQa"
  | "invalidPdf"
  | "unsupported"
  | "noText"
  | "tooLarge"
  | "tooManyRows"
  | "timeout"
  | "crawlEmpty"
  | "siteNotFound"
  | "siteTimeout"
  | "siteBlocked"
  | "siteUnreadable"
  | "storageQuota"
  | "spendCap"
  | "sallaDisconnected"
  | "sallaForbidden"
  | "sallaUnreadable"
  | "zidDisconnected"
  | "zidForbidden"
  | "zidUnreadable"
  | "connectorDisconnected"
  | "connectorGone"
  | "connectorUnreadable"
  | "connectorEmpty"
  | "generic";

const REASONS: readonly (readonly [RegExp, ReasonKey])[] = [
  [/^No crawlable text content/, "crawlEmpty"],
  [/^Website address could not be found$/, "siteNotFound"],
  [/^Website did not respond in time$/, "siteTimeout"],
  [/^Website address is not allowed$/, "siteBlocked"],
  [/^Website could not be read$/, "siteUnreadable"],
  [/^Workspace storage quota exceeded$/, "storageQuota"],
  [/^Workspace monthly AI spend limit reached$/, "spendCap"],
  [/^Salla store is not connected$/, "sallaDisconnected"],
  [/^Salla store did not allow reading its products$/, "sallaForbidden"],
  [/^Salla store could not be read$/, "sallaUnreadable"],
  [/^Zid store is not connected$/, "zidDisconnected"],
  [/^Zid store did not allow reading its products$/, "zidForbidden"],
  [/^Zid store could not be read$/, "zidUnreadable"],
  [/^Knowledge connector is not connected$/, "connectorDisconnected"],
  [/^The connected page or file is no longer shared$/, "connectorGone"],
  [/^The connected page or file could not be read$/, "connectorUnreadable"],
  [/^The connected page or file is empty$/, "connectorEmpty"],
  [/Invalid JSON document/, "invalidJson"],
  [/Invalid Q&A JSON format/, "invalidQa"],
  [/Invalid PDF signature/, "invalidPdf"],
  [/^Unsupported content type/, "unsupported"],
  [/^No extractable text/, "noText"],
  [/^File exceeds \d+ row limit$/, "tooManyRows"],
  [/exceeds|uncompressed size/, "tooLarge"],
  [/timed out/, "timeout"],
  [/^Processing failed\./, "generic"],
];

/**
 * The API's failure reasons are English sentences from a short list; this maps
 * them to a translation key. An unknown sentence has no key and is shown as is.
 */
export function failureReasonKey(
  message: string | null | undefined,
): ReasonKey | null {
  if (!message) return null;
  return REASONS.find(([pattern]) => pattern.test(message))?.[1] ?? null;
}
