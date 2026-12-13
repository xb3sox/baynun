/**
 * Issue #107 review (M4): Meta delivers every customer's Messenger,
 * Instagram and WhatsApp webhooks from one shared pool of addresses, and
 * each delivery is authenticated by its HMAC signature. The global per-IP
 * flood guard must not let one busy workspace's deliveries throttle every
 * other workspace's: signed webhook POSTs get their own, generous bucket.
 */
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HttpException } from "@workspace/shared/utils";

import {
  createGlobalIpRateLimitMiddleware,
  isSignedWebhookRequest,
  memoryRateLimitStore,
  resetRateLimiterStore,
  setRateLimitStoreForTest,
  setTrustedProxyProviderForTest,
} from "../modules/abuse/rate-limiter";

const META_IP = "173.252.127.1";

const buildApp = () =>
  new Hono()
    .basePath("/api")
    .use(
      createGlobalIpRateLimitMiddleware({
        limit: 2,
        signedWebhookLimit: 5,
        windowMs: 60_000,
      }),
    )
    .get("/ping", (c) => c.text("ok"))
    .post("/channels/meta/webhook", (c) => c.text("ok"))
    .post("/whatsapp/webhook", (c) => c.text("ok"))
    .get("/channels/meta/webhook", (c) => c.text("ok"))
    .onError((error, c) =>
      c.text(
        "error",
        error instanceof HttpException && error.status === 429 ? 429 : 500,
      ),
    );

describe("signed webhooks and the global per-IP limit", () => {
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

  it("knows the signed webhook deliveries (POST only)", async () => {
    const app = new Hono()
      .basePath("/api")
      .all("*", (c) => c.json(isSignedWebhookRequest(c)));
    const check = async (method: string, path: string) =>
      (await app.request(`http://localhost${path}`, { method })).json();
    expect(await check("POST", "/api/channels/meta/webhook")).toBe(true);
    expect(await check("POST", "/api/whatsapp/webhook")).toBe(true);
    // Meta's verification handshake is unsigned: the normal limit applies.
    expect(await check("GET", "/api/channels/meta/webhook")).toBe(false);
    expect(await check("POST", "/api/channels/meta/oauth/callback")).toBe(
      false,
    );
  });

  it("gives Meta's shared addresses their own bucket for signed deliveries", async () => {
    const app = buildApp();
    const from = (path: string, method = "POST") =>
      app.request(`http://localhost/api${path}`, {
        method,
        headers: { "x-forwarded-for": META_IP },
      });

    // Past the global limit of 2: deliveries still go through.
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await from("/channels/meta/webhook")).status);
      statuses.push((await from("/whatsapp/webhook")).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);

    // ...and they never used up the address's global bucket.
    expect((await from("/ping", "GET")).status).toBe(200);
    expect((await from("/channels/meta/webhook", "GET")).status).toBe(200);
    expect((await from("/ping", "GET")).status).toBe(429);
  });
});
