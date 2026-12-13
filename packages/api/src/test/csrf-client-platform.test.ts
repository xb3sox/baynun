import { describe, expect, it } from "vitest";

import { appRouter } from "../index";

const ORIGIN = "http://localhost:3000";

const post = (headers: Record<string, string>) =>
  appRouter.request(`${ORIGIN}/api/organizations/org-x/logo`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: "contentType=image/png&contentLength=16",
  });

describe("CSRF origin check", () => {
  it("is not skipped by a client-supplied x-client-platform header", async () => {
    const res = await post({
      origin: "https://evil.example",
      "x-client-platform": "mobile-client",
    });
    expect(res.status).toBe(403);
  });

  // GHSA-46wx-v44x-9hh2: a hyperlink-auditing ping (`<a ping>`) is a
  // cross-site POST with `text/ping` that hono < 4.13.16 let through.
  it("rejects a cross-origin hyperlink-auditing ping (text/ping)", async () => {
    const res = await post({
      origin: "https://evil.example",
      "content-type": "text/ping",
    });
    expect(res.status).toBe(403);
  });

  it("lets a same-origin request past the CSRF check", async () => {
    const res = await post({ origin: ORIGIN });
    expect(res.status).not.toBe(403);
  });
});
