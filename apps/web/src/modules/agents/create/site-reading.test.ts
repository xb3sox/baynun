import { describe, expect, it } from "vitest";

import { crawlReducer, crawlStateFor } from "../lib/create-flow";
import { findSiteSource, isUnderWay, siteReading } from "./site-reading";

import type { CrawlState } from "../lib/create-flow";
import type { StoredSource } from "./site-reading";

const site = "https://acme.sa/";
const key = `a1 ${site}`;
const otherKey = `a2 ${site}`;

const source = (changes: Partial<StoredSource> = {}): StoredSource => ({
  type: "url",
  status: "ready",
  metadata: { seedUrl: site, pagesCount: 7 },
  ...changes,
});

const read = (changes: Partial<Parameters<typeof siteReading>[0]> = {}) =>
  siteReading({
    site,
    crawl: { status: "idle" },
    sources: [source()],
    hasLoadFailed: false,
    refusal: null,
    ...changes,
  });

describe("findSiteSource", () => {
  it("finds the website by its first page, however it was typed", () => {
    const docs = source({ metadata: { seedUrl: "https://acme.sa/docs" } });
    const all = [source({ type: "text", metadata: null }), docs, source()];
    expect(findSiteSource(all, "https://acme.sa/docs/#top")).toBe(docs);
    expect(findSiteSource(all, "https://other.sa/")).toBeUndefined();
  });
});

describe("after a refresh", () => {
  it("says nothing before the sources are loaded", () => {
    expect(read({ sources: undefined })).toEqual({ status: "checking" });
    expect(read({ sources: undefined, hasLoadFailed: true })).toEqual({
      status: "checkFailed",
    });
  });

  it("rebuilds the state from the stored source", () => {
    expect(read({ sources: [] })).toEqual({ status: "unknown" });
    expect(read()).toEqual({ status: "done", pages: 7, skipped: 0 });
    expect(
      read({ sources: [source({ status: "indexing", metadata: null })] }),
    ).toEqual({ status: "unknown" });
    expect(read({ sources: [source({ status: "indexing" })] })).toEqual({
      status: "reading",
      isSlow: false,
    });
  });

  it("says how many pages were skipped", () => {
    const metadata = { seedUrl: site, pagesCount: 18, skippedCount: 2 };
    expect(read({ sources: [source({ metadata })] })).toEqual({
      status: "done",
      pages: 18,
      skipped: 2,
    });
  });

  it("tells waiting apart from reading", () => {
    const during = (status: string) =>
      read({
        sources: [
          source({ status: "pending", latestJob: { status, error: null } }),
        ],
      }).status;
    expect(during("queued")).toBe("queued");
    expect(during("processing")).toBe("reading");
  });

  it("keeps the reason of a failure, also of a second reading", () => {
    const reason = "Website did not respond in time";
    const failed = { status: "failed", reason };
    expect(
      read({ sources: [source({ status: "failed", lastError: reason })] }),
    ).toEqual(failed);
    expect(
      read({
        sources: [
          source({
            refreshFailed: true,
            latestJob: { status: "failed", error: reason },
          }),
        ],
      }),
    ).toEqual(failed);
  });
});

describe("the reading asked for together with the agent", () => {
  it("shows why it was refused, as nothing is stored then", () => {
    expect(read({ sources: [], refusal: "Private address" })).toEqual({
      status: "failed",
      reason: "Private address",
    });
  });

  it("trusts the stored source over a lost answer", () => {
    expect(read({ refusal: "Connection lost" }).status).toBe("done");
  });
});

describe("a reading this page asked for", () => {
  const reading: CrawlState = { status: "reading", key, slow: false };

  it("wins over the stored source", () => {
    expect(read({ crawl: reading })).toEqual({
      status: "reading",
      isSlow: false,
    });
    expect(read({ crawl: reading, sources: [] }).status).toBe("reading");
    expect(read({ crawl: { ...reading, slow: true } })).toEqual({
      status: "reading",
      isSlow: true,
    });
    expect(
      read({ crawl: { status: "failed", key, reason: "timeout" } }),
    ).toEqual({ status: "failed", reason: "timeout" });
    expect(
      read({
        crawl: { status: "done", key, pagesCount: 3, skippedCount: 1 },
      }),
    ).toEqual({ status: "done", pages: 3, skipped: 1 });
  });

  it("leaves it to the stored source once it says nothing itself", () => {
    // Another agent's reading says nothing about this one.
    expect(read({ crawl: crawlStateFor(reading, otherKey) }).status).toBe(
      "done",
    );
    // A newer reading of the site took over.
    expect(
      read({ crawl: crawlReducer(reading, { type: "reset" }) }).status,
    ).toBe("done");
  });
});

it("counts waiting and reading as under way", () => {
  expect(isUnderWay({ status: "queued" })).toBe(true);
  expect(isUnderWay({ status: "reading", isSlow: true })).toBe(true);
  expect(isUnderWay({ status: "unknown" })).toBe(false);
});
