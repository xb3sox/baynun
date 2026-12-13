import { describe, expect, it } from "vitest";

import {
  ApiError,
  apiErrorFromChatError,
  classifyApiError,
  specificApiMessage,
} from "./api-error";
import {
  buildFlowSearch,
  canonicalSeedUrl,
  crawlKey,
  crawlReducer,
  crawlStateFor,
  normalizeWebsiteUrl,
  parseFlowParams,
  websiteReadingState,
} from "./create-flow";

import type { CrawlState } from "./create-flow";

describe("normalizeWebsiteUrl", () => {
  it.each([
    ["example.sa", "https://example.sa/", "example.sa"],
    [
      "  www.Example.SA/about  ",
      "https://www.example.sa/about",
      "www.example.sa",
    ],
    ["http://shop.example.com", "http://shop.example.com/", "shop.example.com"],
    [
      "https://example.com/a?b=1#top",
      "https://example.com/a?b=1",
      "example.com",
    ],
    ["https://example.com.", "https://example.com/", "example.com"],
    [
      "مثال.السعودية",
      "https://xn--mgbh0fb.xn--mgberp4a5d4ar/",
      "xn--mgbh0fb.xn--mgberp4a5d4ar",
    ],
  ])("accepts %s", (raw, url, hostname) => {
    expect(normalizeWebsiteUrl(raw)).toEqual({ ok: true, url, hostname });
  });

  it("asks for a value when empty", () => {
    expect(normalizeWebsiteUrl("   ")).toEqual({ ok: false, reason: "empty" });
  });

  it.each([
    "localhost",
    "localhost:3000",
    "192.168.1.1",
    "ftp://example.com",
    "javascript:alert(1)",
    "https://user:pass@example.com",
    "exa mple.com",
    "https://",
    "example",
    `https://example.com/${"a".repeat(2100)}`,
  ])("rejects %s", (raw) => {
    expect(normalizeWebsiteUrl(raw)).toEqual({ ok: false, reason: "invalid" });
  });
});

const read = (query: string) =>
  parseFlowParams(new URLSearchParams(query), "ar");

describe("flow params", () => {
  it("defaults to the start step in the UI language", () => {
    expect(read("")).toEqual({
      step: "start",
      agentId: null,
      language: "ar",
      site: null,
    });
  });

  it("needs an agent for the later steps", () => {
    expect(read("step=preview").step).toBe("start");
    expect(read("step=knowledge").step).toBe("start");
    expect(read("step=knowledge&agent=a1").step).toBe("knowledge");
    expect(read("step=live&agent=a1").step).toBe("live");
  });

  it("ignores unknown steps, languages and invalid sites", () => {
    expect(read("step=nope&agent=a1&lang=fr&site=javascript:x")).toEqual({
      step: "start",
      agentId: "a1",
      language: "ar",
      site: null,
    });
  });

  it("round-trips through the query string", () => {
    const params = {
      step: "preview" as const,
      agentId: "agt_1",
      language: "en" as const,
      site: "https://acme.sa/",
    };
    expect(read(buildFlowSearch(params).slice(1))).toEqual(params);
  });

  it("resumes a skipped knowledge step after a reload, and from Home's link", () => {
    // "Skip for now" moves on with no site; the reloaded URL keeps the step.
    const skipped = buildFlowSearch({
      step: "preview",
      agentId: "agt_1",
      language: "en",
      site: null,
    });
    expect(skipped).toBe("?step=preview&agent=agt_1&lang=en");
    expect(read(skipped.slice(1))).toEqual({
      step: "preview",
      agentId: "agt_1",
      language: "en",
      site: null,
    });
    // Home links back into the live step without a language: the UI's.
    expect(read("step=live&agent=agt_1")).toEqual({
      step: "live",
      agentId: "agt_1",
      language: "ar",
      site: null,
    });
  });
});

describe("crawlReducer", () => {
  const key = crawlKey("agt_1", "https://acme.sa/");
  const otherKey = crawlKey("agt_2", "https://other.sa/");

  it("walks queued -> reading -> slow -> done", () => {
    let state: CrawlState = { status: "idle" };
    state = crawlReducer(state, { type: "queue", key });
    state = crawlReducer(state, { type: "start", key });
    expect(state).toEqual({ status: "reading", key, slow: false });
    state = crawlReducer(state, { type: "slow", key });
    expect(state).toEqual({ status: "reading", key, slow: true });
    state = crawlReducer(state, {
      type: "succeed",
      key,
      pagesCount: 12,
      skippedCount: 3,
    });
    expect(state).toEqual({
      status: "done",
      key,
      pagesCount: 12,
      skippedCount: 3,
    });
  });

  it("records a failure reason and can retry", () => {
    let state = crawlReducer(
      crawlReducer(crawlReducer({ status: "idle" }, { type: "queue", key }), {
        type: "start",
        key,
      }),
      { type: "fail", key, reason: "timeout" },
    );
    expect(state).toEqual({ status: "failed", key, reason: "timeout" });
    state = crawlReducer(state, { type: "queue", key });
    expect(state.status).toBe("queued");
  });

  it("ignores late results once the state moved on", () => {
    const done: CrawlState = {
      status: "done",
      key,
      pagesCount: 1,
      skippedCount: 0,
    };
    expect(crawlReducer(done, { type: "fail", key, reason: "x" })).toBe(done);
    expect(crawlReducer(done, { type: "slow", key })).toBe(done);
  });

  it("keeps each agent's reading separate", () => {
    const reading: CrawlState = { status: "reading", key, slow: false };
    // A result for another agent never lands on this one.
    expect(
      crawlReducer(reading, {
        type: "succeed",
        key: otherKey,
        pagesCount: 1,
        skippedCount: 0,
      }),
    ).toBe(reading);
    // Viewing another agent shows idle, not this agent's state.
    expect(crawlStateFor(reading, otherKey)).toEqual({ status: "idle" });
    expect(crawlStateFor(reading, key)).toBe(reading);
    // And that agent can be restored even while this one is reading.
    expect(
      crawlReducer(reading, { type: "restore", key: otherKey, source: null }),
    ).toEqual({ status: "unknown", key: otherKey });
  });

  it("restores after a refresh from the stored source", () => {
    const idle: CrawlState = { status: "idle" };
    expect(crawlReducer(idle, { type: "restore", key, source: null })).toEqual({
      status: "unknown",
      key,
    });
    expect(
      crawlReducer(
        { status: "unknown", key },
        {
          type: "restore",
          key,
          source: { status: "ready", pagesCount: 7, errorMessage: null },
        },
      ),
    ).toEqual({ status: "done", key, pagesCount: 7, skippedCount: 0 });
    expect(
      crawlReducer(idle, {
        type: "restore",
        key,
        source: { status: "indexing", pagesCount: null, errorMessage: null },
      }),
    ).toEqual({ status: "reading", key, slow: false, restored: true });
  });

  it("keeps updating a restored reading state until it is final", () => {
    const restored: CrawlState = {
      status: "reading",
      key,
      slow: false,
      restored: true,
    };
    expect(
      crawlReducer(restored, {
        type: "restore",
        key,
        source: { status: "ready", pagesCount: 3, errorMessage: null },
      }),
    ).toEqual({ status: "done", key, pagesCount: 3, skippedCount: 0 });
  });

  it("never lets a restore override a request running in this tab", () => {
    const reading: CrawlState = { status: "reading", key, slow: false };
    expect(crawlReducer(reading, { type: "restore", key, source: null })).toBe(
      reading,
    );
  });

  it("matches the crawler's seed canonicalisation", () => {
    expect(canonicalSeedUrl("https://acme.sa/docs/#top")).toBe(
      "https://acme.sa/docs",
    );
    expect(canonicalSeedUrl("https://acme.sa/")).toBe("https://acme.sa/");
    expect(crawlKey("a", "https://acme.sa/docs/")).not.toBe(
      crawlKey("a", "https://acme.sa/pricing"),
    );
  });
});

describe("websiteReadingState", () => {
  it("lets the latest job decide while a ready site is read again", () => {
    expect(
      websiteReadingState({
        status: "ready",
        latestJob: { status: "queued", error: null },
      }),
    ).toEqual({ status: "pending", error: null });
    expect(
      websiteReadingState({
        status: "ready",
        refreshFailed: true,
        latestJob: {
          status: "failed",
          error: "Website did not respond in time",
        },
      }),
    ).toEqual({ status: "failed", error: "Website did not respond in time" });
    expect(
      websiteReadingState({
        status: "ready",
        latestJob: { status: "completed", error: null },
      }),
    ).toEqual({ status: "ready", error: null });
    expect(
      websiteReadingState({
        status: "failed",
        lastError: "Website could not be read",
      }),
    ).toEqual({ status: "failed", error: "Website could not be read" });
  });

  it("ignores a failed run once the source changed after it", () => {
    expect(
      websiteReadingState({
        status: "ready",
        refreshFailed: false,
        latestJob: { status: "failed", error: "Website could not be read" },
      }),
    ).toEqual({ status: "ready", error: null });
  });
});

describe("classifyApiError", () => {
  const forbidden = new ApiError(403, "error.forbidden", "No permission");

  it("tells an unverified email apart from a missing permission", () => {
    expect(classifyApiError(forbidden, { emailVerified: false })).toBe(
      "verifyEmail",
    );
    expect(classifyApiError(forbidden, { emailVerified: true })).toBe(
      "forbidden",
    );
  });

  it.each([
    ["knowledge.crawl_empty", "crawlEmpty"],
    ["ssrf.dns_resolution_failed", "siteNotFound"],
    ["http.timeout", "siteTimeout"],
    ["ssrf.blocked_private_ip", "siteBlocked"],
    ["http.response_too_large", "siteUnreadable"],
    ["billing.agent_quota_exceeded", "agentQuota"],
    ["knowledge.source_limit_reached", "sourceLimit"],
    ["billing.storage_quota_exceeded", "storageQuota"],
    ["abuse.spend_cap_exceeded", "spendCap"],
    ["agent.model_not_in_plan", "modelNotInPlan"],
    ["billing.scheduled_resync_required", "scheduleNotInPlan"],
    ["eval.no_scenarios", "evalNoScenarios"],
    ["eval.scenario_limit", "evalScenarioLimit"],
    ["eval.run_in_progress", "evalRunInProgress"],
    ["agent.eval_gate_failed", "evalGateFailed"],
    ["something.else", "server"],
  ])("maps %s", (code, kind) => {
    expect(
      classifyApiError(new ApiError(422, code, ""), { emailVerified: true }),
    ).toBe(kind);
  });

  it("treats non-API failures as network errors", () => {
    expect(
      classifyApiError(new TypeError("fetch failed"), { emailVerified: true }),
    ).toBe("network");
  });

  it("reads the API refusal the chat transport carries in its message", () => {
    const refused = apiErrorFromChatError(
      new Error(
        JSON.stringify({
          code: "abuse.spend_cap_exceeded",
          message: "Monthly AI spend cap reached for this workspace.",
          status: 429,
        }),
      ),
    );
    expect(refused).toBeInstanceOf(ApiError);
    expect(classifyApiError(refused, { emailVerified: true })).toBe("spendCap");
    expect(apiErrorFromChatError(new Error("Failed to fetch"))).toBeNull();
    expect(apiErrorFromChatError(new Error('{"text":"hi"}'))).toBeNull();
  });
});

describe("specificApiMessage", () => {
  it("keeps the API's sentence only for a specific unmapped code", () => {
    const twoFactor = new ApiError(
      403,
      "error.twoFactorRequired",
      "Enable 2FA.",
    );
    expect(specificApiMessage(twoFactor, "server")).toBe("Enable 2FA.");
    for (const code of ["common:error.general", "error.general", undefined]) {
      expect(
        specificApiMessage(new ApiError(500, code, "Oops."), "server"),
      ).toBeNull();
    }
    expect(
      specificApiMessage(
        new ApiError(403, "error.forbidden", "No permission."),
        "forbidden",
      ),
    ).toBeNull();
    expect(
      specificApiMessage(new ApiError(422, "x.y", ""), "server"),
    ).toBeNull();
    expect(specificApiMessage(new TypeError("fetch"), "network")).toBeNull();
  });
});
