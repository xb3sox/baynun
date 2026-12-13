import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  checkAndConsumeRateLimits,
  extractClientIp,
  memoryRateLimitStore,
  resetRateLimiterStore,
  scaleGlobalIpLimit,
  setRateLimitStoreForTest,
  throwRateLimitExceeded,
} from "./rate-limiter";

import type { RateLimitBucketSpec, RateLimitStore } from "./rate-limiter";

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;

function bucket(
  key: string,
  limit: number,
  scope: RateLimitBucketSpec["scope"] = "ip",
): RateLimitBucketSpec {
  return { scope, key, limit, windowMs: MINUTE };
}

const failingStore: RateLimitStore = {
  consume: () => Promise.reject(new Error("store down")),
};

beforeEach(() => {
  resetRateLimiterStore();
  setRateLimitStoreForTest(memoryRateLimitStore);
});

afterEach(() => {
  setRateLimitStoreForTest(null);
  resetRateLimiterStore();
});

describe("sliding-window limits", () => {
  it("allows up to the limit, then refuses with retry headers", async () => {
    const spec = [bucket("ip:a", 2)];

    const first = await checkAndConsumeRateLimits(spec, NOW);
    const second = await checkAndConsumeRateLimits(spec, NOW + 1);
    const third = await checkAndConsumeRateLimits(spec, NOW + 2);

    expect(first.allowed).toBe(true);
    expect(first.headers["X-RateLimit-Remaining"]).toBe("1");
    expect(second.headers["X-RateLimit-Remaining"]).toBe("0");
    expect(third.allowed).toBe(false);
    expect(third.exceeded).toMatchObject({
      scope: "ip",
      limit: 2,
      remaining: 0,
      resetAtMs: NOW + MINUTE,
      retryAfterSeconds: 60,
    });
    expect(third.headers["Retry-After"]).toBe("60");
  });

  it("frees capacity as old hits leave the window", async () => {
    const spec = [bucket("ip:b", 1)];
    await checkAndConsumeRateLimits(spec, NOW);

    expect(
      (await checkAndConsumeRateLimits(spec, NOW + MINUTE - 1)).allowed,
    ).toBe(false);
    expect((await checkAndConsumeRateLimits(spec, NOW + MINUTE)).allowed).toBe(
      true,
    );
  });

  it("keeps keys and workspaces independent", async () => {
    await checkAndConsumeRateLimits([bucket("ws:a", 1, "workspace")], NOW);

    expect(
      (await checkAndConsumeRateLimits([bucket("ws:b", 1, "workspace")], NOW))
        .allowed,
    ).toBe(true);
    expect(
      (await checkAndConsumeRateLimits([bucket("ws:a", 1, "workspace")], NOW))
        .allowed,
    ).toBe(false);
  });

  it("records nothing when any bucket refuses (all or nothing)", async () => {
    await checkAndConsumeRateLimits([bucket("session:s", 1, "session")], NOW);

    const refused = await checkAndConsumeRateLimits(
      [bucket("ip:c", 5), bucket("session:s", 1, "session")],
      NOW,
    );
    expect(refused.exceeded?.scope).toBe("session");

    const ipOnly = await checkAndConsumeRateLimits([bucket("ip:c", 5)], NOW);
    expect(ipOnly.headers["X-RateLimit-Remaining"]).toBe("4");
  });

  it("reports the tightest bucket in the headers", async () => {
    const outcome = await checkAndConsumeRateLimits(
      [bucket("ip:d", 100), bucket("ws:d", 3, "workspace")],
      NOW,
    );

    expect(outcome.headers["X-RateLimit-Limit"]).toBe("3");
    expect(outcome.headers["X-RateLimit-Remaining"]).toBe("2");
  });
});

describe("store failures", () => {
  it("fails closed by default with a 503", async () => {
    setRateLimitStoreForTest(failingStore);

    await expect(
      checkAndConsumeRateLimits([bucket("ip:e", 1)], NOW),
    ).rejects.toMatchObject({ status: 503, code: "rate_limit.unavailable" });
  });

  it("fails open only when the caller opts in", async () => {
    setRateLimitStoreForTest(failingStore);

    await expect(
      checkAndConsumeRateLimits([bucket("ip:e", 1)], NOW, "open"),
    ).resolves.toEqual({ allowed: true, headers: {} });
  });
});

describe("throwRateLimitExceeded", () => {
  it("throws a 429 carrying the retry headers", () => {
    expect(() =>
      throwRateLimitExceeded({
        scope: "workspace",
        limit: 10,
        remaining: 0,
        resetAtMs: NOW + 5_000,
        retryAfterSeconds: 5,
      }),
    ).toThrow(expect.objectContaining({ status: 429 }));
  });
});

describe("extractClientIp", () => {
  const spoofed = new Headers({
    "x-forwarded-for": "6.6.6.6, 203.0.113.9",
    "x-real-ip": "7.7.7.7",
    "cf-connecting-ip": "1.1.1.1",
    "x-vercel-forwarded-for": "9.9.9.9, 2.2.2.2",
  });

  it("trusts no header when the provider is none", () => {
    expect(
      extractClientIp(spoofed, { provider: "none", remoteAddress: "5.5.5.5" }),
    ).toBe("5.5.5.5");
    expect(extractClientIp(spoofed, { provider: "none" })).toBeNull();
  });

  it("reads only the header its provider sets", () => {
    expect(extractClientIp(spoofed, { provider: "cloudflare" })).toBe(
      "1.1.1.1",
    );
    expect(extractClientIp(spoofed, { provider: "vercel" })).toBe("2.2.2.2");
  });

  it("takes the rightmost valid forwarded hop, not the client-supplied left one", () => {
    expect(extractClientIp(spoofed, { provider: "forwarded" })).toBe(
      "203.0.113.9",
    );
    expect(
      extractClientIp(new Headers({ "x-forwarded-for": "1.2.3.4, junk" }), {
        provider: "forwarded",
      }),
    ).toBe("1.2.3.4");
  });

  it("ignores invalid values and falls back to the socket address", () => {
    expect(
      extractClientIp(new Headers({ "cf-connecting-ip": "not-an-ip" }), {
        provider: "cloudflare",
        remoteAddress: "::1",
      }),
    ).toBe("::1");
  });
});

describe("scaleGlobalIpLimit", () => {
  it("only relaxes the limit for a local app URL", () => {
    expect(scaleGlobalIpLimit(300, 1, "https://app.example.com")).toBe(300);
    expect(scaleGlobalIpLimit(300, 10, "https://app.example.com")).toBe(300);
    expect(scaleGlobalIpLimit(300, 10, "http://localhost:3000")).toBe(3000);
  });
});
