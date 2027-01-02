import { describe, expect, it } from "vitest";

import {
  KNOWLEDGE_MAX_FILE_BYTES,
  KNOWLEDGE_MAX_INLINE_CHARS,
  KNOWLEDGE_QA_MAX_PAIR_CHARS,
  KNOWLEDGE_UPLOAD_EXTENSIONS,
  KNOWLEDGE_UPLOAD_TYPES,
} from "@workspace/shared/constants";

import {
  buildQaContent,
  charCounter,
  failureReasonKey,
  lastRefreshFailure,
  checkKnowledgeFile,
  findDuplicateWebsite,
  formatBytes,
  KNOWLEDGE_FILE_ACCEPT,
  isSchedulableSource,
  nextPollDelay,
  nextRefresh,
  parseAddParam,
  processingKey,
  sourceKind,
  sourceOrigin,
  sourceStatus,
  sourceTitle,
  summarizeKnowledge,
  STALE_PROCESSING_MS,
  toSyncSchedule,
} from "./knowledge";

const NOW = Date.parse("2026-01-01T12:00:00Z");
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

describe("checkKnowledgeFile", () => {
  it("accepts every type the server accepts, by extension", () => {
    for (const type of KNOWLEDGE_UPLOAD_TYPES) {
      for (const extension of KNOWLEDGE_UPLOAD_EXTENSIONS[type]) {
        expect(
          checkKnowledgeFile({ name: `file${extension}`, size: 10 }),
        ).toEqual({ ok: true, contentType: type });
      }
    }
  });

  it("trusts the extension over a wrong browser MIME type", () => {
    expect(
      checkKnowledgeFile({
        name: "prices.CSV",
        size: 10,
        type: "application/vnd.ms-excel",
      }),
    ).toEqual({ ok: true, contentType: "text/csv" });
    expect(
      checkKnowledgeFile({ name: "notes.md", size: 10, type: "" }),
    ).toEqual({ ok: true, contentType: "text/markdown" });
  });

  it("falls back to the MIME type when there is no known extension", () => {
    expect(
      checkKnowledgeFile({ name: "notes", size: 10, type: "text/plain" }),
    ).toEqual({ ok: true, contentType: "text/plain" });
  });

  it("rejects types the server does not take", () => {
    for (const name of ["a.docx", "a.xls", "a.png", "a.exe", "a"]) {
      expect(checkKnowledgeFile({ name, size: 10 })).toEqual({
        ok: false,
        reason: "type",
      });
    }
  });

  it("enforces the shared size limit exactly and rejects empty files", () => {
    expect(
      checkKnowledgeFile({ name: "a.pdf", size: KNOWLEDGE_MAX_FILE_BYTES }).ok,
    ).toBe(true);
    expect(
      checkKnowledgeFile({
        name: "a.pdf",
        size: KNOWLEDGE_MAX_FILE_BYTES + 1,
      }),
    ).toEqual({ ok: false, reason: "size" });
    expect(checkKnowledgeFile({ name: "a.pdf", size: 0 })).toEqual({
      ok: false,
      reason: "empty",
    });
  });

  it("lists every accepted extension for the file picker", () => {
    for (const type of KNOWLEDGE_UPLOAD_TYPES) {
      for (const extension of KNOWLEDGE_UPLOAD_EXTENSIONS[type]) {
        expect(KNOWLEDGE_FILE_ACCEPT.split(",")).toContain(extension);
      }
    }
  });
});

const origin = (type: string, integration?: string) =>
  sourceOrigin({ type, metadata: integration ? { integration } : null });
const title = (name: string, type: string) => sourceTitle({ name, type });

describe("source status and kind", () => {
  it("maps API statuses to what the page shows", () => {
    expect(sourceStatus("ready")).toBe("ready");
    expect(sourceStatus("failed")).toBe("failed");
    expect(sourceStatus("pending")).toBe("processing");
    expect(sourceStatus("indexing")).toBe("processing");
    expect(sourceStatus("something-new")).toBe("processing");
  });

  it("falls back to text for an unknown source type", () => {
    expect(sourceKind("url")).toBe("url");
    expect(sourceKind("qa")).toBe("qa");
    expect(sourceKind("file")).toBe("file");
    expect(sourceKind("other")).toBe("text");
  });

  it("names the app a source came from", () => {
    expect(origin("url")).toBe("url");
    expect(origin("url", "salla")).toBe("salla");
    expect(origin("url", "zid")).toBe("zid");
    expect(origin("text", "notion")).toBe("notion");
    expect(origin("file", "google_drive")).toBe("googleDrive");
    expect(origin("file", "something-new")).toBe("file");
  });

  it("titles a website without its scheme, and nothing else", () => {
    expect(title("https://example.com/", "url")).toBe("example.com");
    expect(title("HTTP://example.com/ar/help", "url")).toBe(
      "example.com/ar/help",
    );
    expect(title("https://example.com/", "text")).toBe("https://example.com/");
    expect(title("menu.pdf", "file")).toBe("menu.pdf");
  });
});

describe("summarizeKnowledge", () => {
  it("counts ready, processing and failed sources of every type", () => {
    expect(summarizeKnowledge([])).toEqual({
      ready: 0,
      processing: 0,
      failed: 0,
    });
    expect(
      summarizeKnowledge([
        { status: "ready" },
        { status: "ready" },
        { status: "pending" },
        { status: "indexing" },
        { status: "failed" },
      ]),
    ).toEqual({ ready: 2, processing: 2, failed: 1 });
  });
});

describe("nextPollDelay", () => {
  const processing = { status: "indexing", updatedAt: iso(1_000) };
  const ready = { status: "ready", updatedAt: iso(1_000) };

  it("stops when nothing is processing", () => {
    expect(nextPollDelay(undefined, 0, NOW)).toBe(false);
    expect(nextPollDelay([], 0, NOW)).toBe(false);
    expect(nextPollDelay([ready, { ...ready, status: "failed" }], 0, NOW)).toBe(
      false,
    );
  });

  it("backs off while something is processing, up to a ceiling", () => {
    const delays = [0, 1, 2, 3, 4, 5, 50].map((attempt) =>
      nextPollDelay([processing], attempt, NOW),
    );
    expect(delays).toEqual([3000, 5000, 8000, 15000, 30000, 30000, 30000]);
  });

  it("keeps polling while a ready source is being read again", () => {
    const refreshing = {
      ...ready,
      id: "r",
      latestJob: { status: "queued" },
    };
    expect(nextPollDelay([refreshing], 0, NOW)).toBe(3000);
    expect(processingKey([refreshing], NOW)).toBe("r");
    const done = { ...refreshing, latestJob: { status: "failed" } };
    expect(nextPollDelay([done], 0, NOW)).toBe(false);
  });

  it("does not poll for a source stuck in processing", () => {
    const stuck = {
      status: "pending",
      updatedAt: iso(STALE_PROCESSING_MS + 1),
    };
    expect(nextPollDelay([stuck], 0, NOW)).toBe(false);
    expect(nextPollDelay([stuck, processing], 0, NOW)).toBe(3000);
  });

  it("changes the key only when the processing set changes", () => {
    const a = { id: "a", ...processing };
    const b = { id: "b", ...processing };
    expect(processingKey([a], NOW)).toBe(processingKey([a], NOW));
    expect(processingKey([a], NOW)).not.toBe(processingKey([a, b], NOW));
    expect(processingKey([{ id: "c", ...ready }], NOW)).toBe("");
  });
});

describe("findDuplicateWebsite", () => {
  const sources = [
    { type: "url", name: "https://example.com/" },
    { type: "text", name: "https://other.com/" },
  ];

  it("matches the same site regardless of a trailing slash or hash", () => {
    expect(findDuplicateWebsite(sources, "https://example.com")).toBe(true);
    expect(findDuplicateWebsite(sources, "https://example.com/#top")).toBe(
      true,
    );
  });

  it("ignores other sites and non-website sources", () => {
    expect(findDuplicateWebsite(sources, "https://example.com/about")).toBe(
      false,
    );
    expect(findDuplicateWebsite(sources, "https://other.com/")).toBe(false);
  });
});

describe("charCounter", () => {
  it("tracks the shared inline limit", () => {
    expect(charCounter("abc")).toEqual({
      count: 3,
      max: KNOWLEDGE_MAX_INLINE_CHARS,
      over: false,
      near: false,
    });
    expect(charCounter("x".repeat(KNOWLEDGE_MAX_INLINE_CHARS)).over).toBe(
      false,
    );
    expect(charCounter("x".repeat(KNOWLEDGE_MAX_INLINE_CHARS + 1)).over).toBe(
      true,
    );
    expect(charCounter("x".repeat(90), 100).near).toBe(true);
  });
});

describe("buildQaContent", () => {
  it("keeps filled pairs, drops blank ones and trims", () => {
    const result = buildQaContent([
      { question: " متى تفتحون؟ ", answer: " من 9 صباحا " },
      { question: "", answer: "  " },
    ]);
    expect(result).toEqual({
      ok: true,
      count: 1,
      content: JSON.stringify([
        { question: "متى تفتحون؟", answer: "من 9 صباحا" },
      ]),
    });
  });

  it("rejects no pairs and half-filled pairs", () => {
    expect(buildQaContent([])).toEqual({ ok: false, reason: "empty" });
    expect(buildQaContent([{ question: " ", answer: "" }])).toEqual({
      ok: false,
      reason: "empty",
    });
    expect(
      buildQaContent([
        { question: "Q1", answer: "A1" },
        { question: "Q2", answer: "" },
      ]),
    ).toEqual({ ok: false, reason: "incomplete" });
  });

  it("rejects content over the shared limit", () => {
    const pair = { question: "Q", answer: "a".repeat(5000) };
    const count = Math.ceil(KNOWLEDGE_MAX_INLINE_CHARS / 5000) + 1;
    expect(buildQaContent(Array.from({ length: count }, () => pair))).toEqual({
      ok: false,
      reason: "tooLong",
    });
  });

  it("rejects a pair longer than one stored chunk holds", () => {
    const question = "Refunds?";
    const fits = "a".repeat(KNOWLEDGE_QA_MAX_PAIR_CHARS - question.length);
    expect(buildQaContent([{ question, answer: fits }])).toMatchObject({
      ok: true,
    });
    expect(buildQaContent([{ question, answer: `${fits}a` }])).toEqual({
      ok: false,
      reason: "pairTooLong",
    });
  });
});

describe("parseAddParam", () => {
  it("opens the named tab, or the first for anything else", () => {
    expect(parseAddParam(null)).toBeNull();
    expect(parseAddParam("files")).toBe("files");
    expect(parseAddParam("qa")).toBe("qa");
    expect(parseAddParam("1")).toBe("website");
    expect(parseAddParam("")).toBe("website");
  });
});

describe("formatBytes", () => {
  it("uses bytes, kB and MB as the size grows", () => {
    expect(formatBytes(23, "en")).toMatch(/^23\s*byte$/);
    expect(formatBytes(2048, "en")).toMatch(/^2\s*kB$/);
    expect(formatBytes(5 * 1024 * 1024, "en")).toMatch(/5\s*MB/);
  });

  it("writes the unit out in Arabic", () => {
    expect(formatBytes(2048, "ar")).toMatch(/^2\s*كيلوبايت$/);
    expect(formatBytes(5 * 1024 * 1024, "ar")).toMatch(/^5\s*ميغابايت$/);
  });
});

describe("failureReasonKey", () => {
  it("maps the API's failure sentences to a translation key", () => {
    expect(
      failureReasonKey("Unsupported content type: Invalid PDF signature"),
    ).toBe("invalidPdf");
    expect(
      failureReasonKey("Unsupported content type: Invalid JSON document"),
    ).toBe("invalidJson");
    expect(
      failureReasonKey(
        "Unsupported content type: Invalid Q&A JSON format; each item must include question and answer",
      ),
    ).toBe("invalidQa");
    expect(failureReasonKey("Unsupported content type: application/zip")).toBe(
      "unsupported",
    );
    expect(failureReasonKey("No extractable text found in document")).toBe(
      "noText",
    );
    expect(failureReasonKey("File exceeds 25MB limit")).toBe("tooLarge");
    expect(failureReasonKey("File exceeds 5000 row limit")).toBe("tooManyRows");
    expect(failureReasonKey("Document parsing timed out")).toBe("timeout");
    expect(
      failureReasonKey("No crawlable text content extracted from target URL"),
    ).toBe("crawlEmpty");
    expect(failureReasonKey("Website address could not be found")).toBe(
      "siteNotFound",
    );
    expect(failureReasonKey("Website did not respond in time")).toBe(
      "siteTimeout",
    );
    expect(failureReasonKey("Website address is not allowed")).toBe(
      "siteBlocked",
    );
    expect(failureReasonKey("Website could not be read")).toBe(
      "siteUnreadable",
    );
    expect(failureReasonKey("Workspace storage quota exceeded")).toBe(
      "storageQuota",
    );
    expect(failureReasonKey("Workspace monthly AI spend limit reached")).toBe(
      "spendCap",
    );
    expect(failureReasonKey("Salla store is not connected")).toBe(
      "sallaDisconnected",
    );
    expect(failureReasonKey("Salla store could not be read")).toBe(
      "sallaUnreadable",
    );
    expect(
      failureReasonKey("Salla store did not allow reading its products"),
    ).toBe("sallaForbidden");
    expect(failureReasonKey("Zid store is not connected")).toBe(
      "zidDisconnected",
    );
    expect(failureReasonKey("Zid store could not be read")).toBe(
      "zidUnreadable",
    );
    expect(
      failureReasonKey("Zid store did not allow reading its products"),
    ).toBe("zidForbidden");
    expect(
      failureReasonKey(
        "Processing failed. Try again, or delete the source and add it again.",
      ),
    ).toBe("generic");
  });

  it("has no key for an unknown or empty reason", () => {
    expect(failureReasonKey("Something new")).toBeNull();
    expect(failureReasonKey("")).toBeNull();
    expect(failureReasonKey(null)).toBeNull();
  });
});

describe("lastRefreshFailure", () => {
  it("shows the failure only when the server says the refresh failed", () => {
    expect(
      lastRefreshFailure({
        refreshFailed: true,
        latestJob: {
          status: "failed",
          error: "No crawlable text content extracted from target URL",
        },
      }),
    ).toEqual({
      reason: "No crawlable text content extracted from target URL",
    });
    expect(
      lastRefreshFailure({
        refreshFailed: true,
        latestJob: { status: "failed", error: null },
      }),
    ).toEqual({ reason: "" });
  });

  it("shows nothing once the source changed after the failed run (a purge)", () => {
    expect(
      lastRefreshFailure({
        refreshFailed: false,
        latestJob: { status: "failed", error: "Website could not be read" },
      }),
    ).toBeNull();
    expect(lastRefreshFailure({ latestJob: null })).toBeNull();
  });
});

describe("refresh schedule", () => {
  it("reads unknown or missing schedules as manual", () => {
    expect(toSyncSchedule("daily")).toBe("daily");
    expect(toSyncSchedule(null)).toBe("manual");
    expect(toSyncSchedule("monthly")).toBe("manual");
  });

  it("schedules only crawled websites and synced Salla or Zid stores", () => {
    const site = { type: "url", metadata: { seedUrl: "https://a.sa" } };
    expect(isSchedulableSource(site)).toBe(true);
    expect(isSchedulableSource({ ...site, storagePath: "k/a.pdf" })).toBe(
      false,
    );
    expect(isSchedulableSource({ type: "text", metadata: null })).toBe(false);
    const store = { type: "url", metadata: { integration: "salla" } };
    expect(isSchedulableSource(store)).toBe(true);
    expect(isSchedulableSource({ ...store, type: "text" })).toBe(false);
    expect(
      isSchedulableSource({ type: "url", metadata: { integration: "zid" } }),
    ).toBe(true);
  });

  it("schedules pages and files imported from Notion or Google Drive (#513)", () => {
    const page = {
      type: "text",
      metadata: { integration: "notion", externalId: "p1" },
    };
    expect(isSchedulableSource(page)).toBe(true);
    expect(
      isSchedulableSource({
        type: "text",
        metadata: { integration: "google_drive", externalId: "f1" },
      }),
    ).toBe(true);
    expect(
      isSchedulableSource({
        type: "text",
        metadata: { integration: "notion" },
      }),
    ).toBe(false);
    expect(isSchedulableSource({ ...page, storagePath: "k/a.pdf" })).toBe(
      false,
    );
  });

  it("explains connector re-sync failures", () => {
    expect(failureReasonKey("Knowledge connector is not connected")).toBe(
      "connectorDisconnected",
    );
    expect(
      failureReasonKey("The connected page or file is no longer shared"),
    ).toBe("connectorGone");
    expect(failureReasonKey("The connected page or file is empty")).toBe(
      "connectorEmpty",
    );
  });

  it("never shows a past next refresh", () => {
    expect(nextRefresh(null, NOW)).toBeNull();
    expect(nextRefresh(new Date(NOW + 60_000).toISOString(), NOW)).toEqual({
      kind: "at",
      time: new Date(NOW + 60_000),
    });
    expect(nextRefresh(iso(60_000), NOW)).toEqual({ kind: "pending" });
    expect(nextRefresh(new Date(NOW).toISOString(), NOW)).toEqual({
      kind: "pending",
    });
  });
});
