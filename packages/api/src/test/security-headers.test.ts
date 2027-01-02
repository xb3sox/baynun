import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { UNSUBSCRIBE_STYLE_HASH } from "../modules/escalation/unsubscribe-page";
import {
  API_CONTENT_SECURITY_POLICY,
  apiSecurityHeaders,
} from "../security-headers";

const app = new Hono()
  .basePath("/api")
  .use(apiSecurityHeaders)
  .get("/status", (c) => c.json({ ok: true }))
  .get("/ok", (c) => c.json({ ok: true }))
  .get("/redirect", () => Response.redirect("https://example.com/", 302))
  .get("/escalation/unsubscribe/:id", (c) => c.html("<p>ok</p>"))
  .get("/boom", () => {
    throw new Error("boom");
  })
  .onError((_, c) => c.json({ error: true }, 500));

describe("apiSecurityHeaders", () => {
  it.each([
    "/api/ok",
    "/api/redirect",
    "/api/boom",
    "/api/missing",
    "/api/status",
    "/api/escalation/unsubscribe",
    "/api/escalation/unsubscribe/one/more",
  ])("sets a no-content, no-framing CSP on %s", async (path) => {
    const res = await app.request(path);

    expect(res.headers.get("content-security-policy")).toBe(
      API_CONTENT_SECURITY_POLICY,
    );
    expect(API_CONTENT_SECURITY_POLICY).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("lets the unsubscribe page load its own style block and nothing else", async () => {
    const res = await app.request("/api/escalation/unsubscribe/conv_1?token=t");

    expect(res.headers.get("content-security-policy")).toBe(
      `default-src 'none'; style-src '${UNSUBSCRIBE_STYLE_HASH}'; frame-ancestors 'none'`,
    );
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});
