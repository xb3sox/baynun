import { Hono } from "hono";
import { hc } from "hono/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HttpException } from "@workspace/shared/utils";

import {
  createGlobalIpRateLimitMiddleware,
  memoryRateLimitStore,
  resetRateLimiterStore,
  setRateLimitStoreForTest,
  setTrustedProxyProviderForTest,
} from "../modules/abuse/rate-limiter";
import { createInProcessFetch } from "../utils";

import type { TrustedProxyProvider } from "../modules/abuse/rate-limiter";

const VISITOR_A = "203.0.113.10";
const VISITOR_B = "198.51.100.20";

const buildApp = () =>
  new Hono()
    .basePath("/api")
    .use(createGlobalIpRateLimitMiddleware({ limit: 2, windowMs: 60_000 }))
    .get("/ping", (c) => c.text("ok"))
    .onError((error, c) =>
      c.text(
        "error",
        error instanceof HttpException && error.status === 429 ? 429 : 500,
      ),
    );

// What a server component sends: the visitor's request headers, copied.
const visitorHeaders: Record<
  Exclude<TrustedProxyProvider, "none">,
  (ip: string) => Record<string, string>
> = {
  cloudflare: (ip) => ({ "cf-connecting-ip": ip }),
  vercel: (ip) => ({ "x-vercel-forwarded-for": ip }),
  forwarded: (ip) => ({ "x-forwarded-for": ip }),
  "gcp-lb": (ip) => ({ "x-forwarded-for": `${ip}, 34.0.0.1` }),
};

describe("server-render API calls are keyed by the visitor", () => {
  beforeEach(() => {
    resetRateLimiterStore();
    setRateLimitStoreForTest(memoryRateLimitStore);
  });

  afterEach(() => {
    setRateLimitStoreForTest(null);
    setTrustedProxyProviderForTest(null);
    resetRateLimiterStore();
  });

  it.each(Object.entries(visitorHeaders))(
    "with TRUSTED_PROXY_PROVIDER=%s, one visitor's limit never blocks another",
    async (provider, headersFor) => {
      setTrustedProxyProviderForTest(provider as TrustedProxyProvider);
      const app = buildApp();
      const clientFor = (ip: string) =>
        hc<typeof app>("https://app.example.com", {
          fetch: createInProcessFetch(app),
          headers: headersFor(ip),
        });

      const visitorA = clientFor(VISITOR_A);
      const visitorB = clientFor(VISITOR_B);

      expect((await visitorA.api.ping.$get()).status).toBe(200);
      expect((await visitorA.api.ping.$get()).status).toBe(200);
      const limited = await visitorA.api.ping.$get();
      expect(limited.status).toBe(429);

      // Over HTTP these calls left through the proxy, which keyed them all
      // by the web server's address; in process each visitor keeps its own.
      expect((await visitorB.api.ping.$get()).status).toBe(200);
    },
  );
});
