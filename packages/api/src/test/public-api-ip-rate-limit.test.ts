/**
 * Issue #495 (owner review): Zapier calls the public API for every customer
 * from a small shared pool of addresses. Requests that carry an API key are
 * limited per key behind the global flood guard, so they get their own,
 * generous per-IP bucket instead of the address's global one.
 */
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HttpException } from "@workspace/shared/utils";

import {
  createGlobalIpRateLimitMiddleware,
  isApiKeyRequest,
  memoryRateLimitStore,
  resetRateLimiterStore,
  setRateLimitStoreForTest,
  setTrustedProxyProviderForTest,
} from "../modules/abuse/rate-limiter";

const ZAPIER_IP = "54.86.9.50";

const buildApp = () =>
  new Hono()
    .basePath("/api")
    .use(
      createGlobalIpRateLimitMiddleware({
        limit: 2,
        apiKeyLimit: 5,
        windowMs: 60_000,
      }),
    )
    .get("/ping", (c) => c.text("ok"))
    .get("/v1/agents", (c) => c.text("ok"))
    .post("/v1/mcp", (c) => c.text("ok"))
    .onError((error, c) =>
      c.text(
        "error",
        error instanceof HttpException && error.status === 429 ? 429 : 500,
      ),
    );

describe("API-key requests and the global per-IP limit", () => {
  beforeEach(() => {
    resetRateLimiterStore();
    setRateLimitStoreForTest(memoryRateLimitStore);
    setTrustedProxyProviderForTest("forwarded");
  });

  afterEach(() => {
    setRateLimitStoreForTest(null);
    setTrustedProxyProviderForTest(null);
    resetRateLimiterStore();
  });

  it("knows public API calls that carry a Baynun key", async () => {
    const app = new Hono()
      .basePath("/api")
      .all("*", (c) => c.json(isApiKeyRequest(c)));
    const check = async (path: string, authorization?: string) =>
      (
        await app.request(`http://localhost${path}`, {
          headers: authorization ? { authorization } : {},
        })
      ).json();
    expect(await check("/api/v1/agents", "Bearer baynun_abc")).toBe(true);
    expect(await check("/api/v1/mcp", "Bearer baynun_abc")).toBe(true);
    // No key, another scheme, or outside the public API: the normal limit.
    expect(await check("/api/v1/agents")).toBe(false);
    expect(await check("/api/v1/agents", "Bearer sk_abc")).toBe(false);
    expect(await check("/api/ping", "Bearer baynun_abc")).toBe(false);
    expect(await check("/api/v1x/agents", "Bearer baynun_abc")).toBe(false);
  });

  it("gives key-carrying calls from a shared address their own bucket", async () => {
    const app = buildApp();
    const from = (path: string, method = "GET", key = true) =>
      app.request(`http://localhost/api${path}`, {
        method,
        headers: {
          "x-forwarded-for": ZAPIER_IP,
          ...(key ? { authorization: "Bearer baynun_abc" } : {}),
        },
      });

    // Past the global limit of 2: keyed calls still go through.
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await from("/v1/agents")).status);
      statuses.push((await from("/v1/mcp", "POST")).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);

    // ...and they never used up the address's global bucket.
    expect((await from("/ping", "GET", false)).status).toBe(200);
    expect((await from("/v1/agents", "GET", false)).status).toBe(200);
    expect((await from("/v1/agents", "GET", false)).status).toBe(429);
  });
});
