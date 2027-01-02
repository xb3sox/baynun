import { canonicalSeedUrl, websiteReadingState } from "../lib/create-flow";
import { sourceStatus } from "../lib/knowledge";

import type { CrawlState } from "../lib/create-flow";

/** Where reading the website stands, in terms a person can be told. */
export type SiteReading =
  /** Not known yet: the agent's sources are still loading, or did not load. */
  | { readonly status: "checking" | "checkFailed" }
  | { readonly status: "queued" }
  | { readonly status: "reading"; readonly isSlow: boolean }
  | {
      readonly status: "done";
      readonly pages: number;
      readonly skipped: number;
    }
  | { readonly status: "failed"; readonly reason: string }
  /** Asked for, but nothing is stored yet. */
  | { readonly status: "unknown" };

/** The slice of a stored source this file reads. */
export interface StoredSource {
  readonly type: string;
  readonly status: string;
  readonly metadata: Record<string, unknown> | null;
  readonly lastError?: string | null;
  readonly latestJob?: {
    readonly status: string;
    readonly error: string | null;
  } | null;
  readonly refreshFailed?: boolean;
}

export function findSiteSource<Source extends StoredSource>(
  sources: readonly Source[],
  site: string,
): Source | undefined {
  const seed = canonicalSeedUrl(site);
  return sources.find(
    (source) => source.type === "url" && source.metadata?.seedUrl === seed,
  );
}

/**
 * What the server remembers. `reason` stays the worker's own sentence: the
 * page translates it.
 */
function storedReading(source: StoredSource | undefined): SiteReading {
  if (!source) return { status: "unknown" };
  if (source.latestJob?.status === "queued") return { status: "queued" };
  const { status, error } = websiteReadingState(source);
  switch (sourceStatus(status)) {
    case "ready":
      return {
        status: "done",
        pages: count(source.metadata?.pagesCount),
        skipped: count(source.metadata?.skippedCount),
      };
    case "failed":
      return { status: "failed", reason: error ?? "" };
    case "processing":
      return { status: "reading", isSlow: false };
  }
}

function liveReading(crawl: CrawlState): SiteReading | null {
  switch (crawl.status) {
    case "idle":
      return null;
    case "queued":
      return { status: "queued" };
    case "reading":
      return { status: "reading", isSlow: crawl.slow };
    case "failed":
      return { status: "failed", reason: crawl.reason };
    case "done":
      return {
        status: "done",
        pages: crawl.pagesCount,
        skipped: crawl.skippedCount,
      };
  }
}

/**
 * One answer from everything known. A reading this page asked for wins over
 * the stored one, which may still describe the reading before it.
 */
export function siteReading({
  site,
  crawl,
  sources,
  hasLoadFailed,
  refusal,
}: {
  readonly site: string;
  readonly crawl: CrawlState;
  readonly sources: readonly StoredSource[] | undefined;
  readonly hasLoadFailed: boolean;
  /** Why the server refused to queue it, if it did. */
  readonly refusal: string | null;
}): SiteReading {
  const live = liveReading(crawl);
  if (live) return live;
  if (!sources) return { status: hasLoadFailed ? "checkFailed" : "checking" };
  const stored = storedReading(findSiteSource(sources, site));
  return stored.status === "unknown" && refusal !== null
    ? { status: "failed", reason: refusal }
    : stored;
}

export const isUnderWay = (reading: SiteReading): boolean =>
  reading.status === "queued" || reading.status === "reading";

const count = (value: unknown) => (typeof value === "number" ? value : 0);
