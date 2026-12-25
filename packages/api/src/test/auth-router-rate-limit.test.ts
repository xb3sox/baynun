import { Hono } from "hono";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { setTrustedProxyProviderForTest } from "../modules/abuse/rate-limiter";
import { authRouter } from "../modules/auth/router";
import { onError } from "../utils/on-error";
import { nextRouteHandlerRequest } from "./next-request";

const CLIENT_IP_HEADER = "x-baynun-client-ip";

const { handler } = vi.hoisted(() => ({
  handler: vi.fn<(request: Request) => Promise<Response>>(),
}));

vi.mock("@workspace/auth/server", () => ({
  auth: { handler },
  CLIENT_IP_HEADER: "x-baynun-client-ip",
  runWithWaitUntil: (_waitUntil: unknown, run: () => unknown) => run(),
}));

const app = new Hono<{ Variables: { locale: string } }>()
  .route("/api/auth", authRouter)
  .onError(onError);

const signIn = (headers: Record<string, string>) =>
  app.request("http://localhost:3000/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ email: "a@example.com", password: "x" }),
  });

beforeEach(() => {
  handler.mockReset();
  handler.mockResolvedValue(new Response("{}", { status: 200 }));
});

afterAll(() => {
  setTrustedProxyProviderForTest(null);
});

describe("auth router client IP and 429 handling", () => {
  it("replaces a client-supplied internal IP header with the resolved IP", async () => {
    setTrustedProxyProviderForTest("cloudflare");
    await signIn({
      [CLIENT_IP_HEADER]: "1.1.1.1",
      "x-forwarded-for": "2.2.2.2",
      "cf-connecting-ip": "203.0.113.9",
    });

    const forwarded = handler.mock.calls[0]?.[0];
    expect(forwarded?.headers.get(CLIENT_IP_HEADER)).toBe("203.0.113.9");
    expect(await forwarded?.json()).toEqual({
      email: "a@example.com",
      password: "x",
    });
  });

  // Next.js route handlers pass a Proxy around the request; re-wrapping it
  // with `new Request(raw, init)` threw "Failed to parse URL from [object
  // Request]" (a 500 on every sign-in), which plain `Request` tests missed.
  it("forwards a Next.js route handler request without re-wrapping it", async () => {
    setTrustedProxyProviderForTest("cloudflare");
    const request = new Request(
      "http://localhost:3000/api/auth/sign-in/email",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [CLIENT_IP_HEADER]: "1.1.1.1",
          "cf-connecting-ip": "203.0.113.9",
        },
        body: JSON.stringify({ email: "a@example.com", password: "x" }),
      },
    );

    const res = await app.fetch(nextRouteHandlerRequest(request));

    expect(res.status).toBe(200);
    const forwarded = handler.mock.calls[0]?.[0];
    expect(forwarded?.headers.get(CLIENT_IP_HEADER)).toBe("203.0.113.9");
    expect(await forwarded?.json()).toEqual({
      email: "a@example.com",
      password: "x",
    });
  });

  it("drops the internal header when no IP resolves", async () => {
    setTrustedProxyProviderForTest("cloudflare");
    await signIn({
      [CLIENT_IP_HEADER]: "1.1.1.1",
      "x-forwarded-for": "2.2.2.2",
    });

    expect(handler.mock.calls[0]?.[0].headers.has(CLIENT_IP_HEADER)).toBe(
      false,
    );
  });

  it("exposes Better Auth's retry hint as a standard Retry-After header", async () => {
    handler.mockResolvedValue(
      new Response(JSON.stringify({ message: "Too many requests." }), {
        status: 429,
        headers: { "X-Retry-After": "42" },
      }),
    );

    const res = await signIn({});
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    expect(await res.json()).toMatchObject({
      status: 429,
      code: "auth:error.code.tooManyAttempts",
      message: "لقد أجريت محاولات كثيرة. يرجى المحاولة لاحقًا.",
    });
  });
});
