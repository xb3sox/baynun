const MAX_REASON_CHARS = 300;

/**
 * The stored failure message is a raw exception, so only the failures a person
 * can act on are passed on, and only as these exact shapes. Everything else
 * (database, storage, network, credentials, file paths, anything new) becomes
 * the generic reason, and the details stay in the server logs.
 */
const SAFE_REASONS: readonly RegExp[] = [
  /^Unsupported content type: Invalid JSON document$/,
  /^Unsupported content type: Invalid Q&A JSON format; each item must include question and answer$/,
  /^Unsupported content type: Invalid Q&A JSON format; a question and its answer may hold at most \d+ characters$/,
  /^Unsupported content type: Invalid PDF signature$/,
  /^Unsupported content type: Invalid XLSX workbook$/,
  /^Unsupported content type: [\w.+-]+\/[\w.+-]+$/,
  /^No extractable text found in document$/,
  /^File exceeds \d+MB limit$/,
  /^File exceeds \d+ row limit$/,
  /^Document exceeds safe uncompressed size limit$/,
  /^Document parsing timed out$/,
  // Website readings (CRAWL_FAILURE in indexer.ts).
  /^No crawlable text content extracted from target URL$/,
  /^Website address could not be found$/,
  /^Website did not respond in time$/,
  /^Website address is not allowed$/,
  /^Website could not be read$/,
  /^Workspace storage quota exceeded$/,
  // Synced Salla stores (SALLA_CATALOG_FAILURE in integrations/salla).
  /^Salla store is not connected$/,
  /^Salla store did not allow reading its products$/,
  /^Salla store could not be read$/,
  // Synced Zid stores (ZID_CATALOG_FAILURE in integrations/zid).
  /^Zid store is not connected$/,
  /^Zid store did not allow reading its products$/,
  /^Zid store could not be read$/,
  // Pages and files re-read by a knowledge connector (CONNECTOR_SYNC_FAILURE
  // in integrations/knowledge-sync.ts).
  /^Knowledge connector is not connected$/,
  /^The connected page or file is no longer shared$/,
  /^The connected page or file could not be read$/,
  /^The connected page or file is empty$/,
  // Refusals by the worker's workspace gates (INGEST_REFUSED in indexer.ts).
  /^Workspace monthly AI spend limit reached$/,
];

export const GENERIC_FAILURE_REASON =
  "Processing failed. Try again, or delete the source and add it again.";

/** The reason shown to workspace members for a failed source. */
export function publicFailureReason(
  message: string | null | undefined,
): string | null {
  if (!message) return null;
  const compact = message.replace(/\s+/g, " ").trim();
  if (!compact) return null;
  return SAFE_REASONS.some((pattern) => pattern.test(compact))
    ? compact.slice(0, MAX_REASON_CHARS)
    : GENERIC_FAILURE_REASON;
}

/**
 * An ingestion outcome as returned to the caller: the same fields, with the
 * failure reason made safe to show.
 */
export function withPublicReason<T extends { errorMessage?: string }>(
  outcome: T,
): T {
  if (!outcome.errorMessage) return outcome;
  const errorMessage =
    publicFailureReason(outcome.errorMessage) ?? GENERIC_FAILURE_REASON;
  return { ...outcome, errorMessage };
}
