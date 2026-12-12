import { describe, expect, it } from "vitest";

import { extractClientIp } from "../modules/abuse/rate-limiter";
import { validateProductionConfig } from "../production-config";

const gcp = (xff: string | null, remoteAddress: string | null = "10.10.2.5") =>
  extractClientIp(new Headers(xff === null ? {} : { "x-forwarded-for": xff }), {
    provider: "gcp-lb",
    remoteAddress,
  });

const problemNames = (provider: string) =>
  validateProductionConfig(
    { NODE_ENV: "production", TRUSTED_PROXY_PROVIDER: provider },
    "server",
  ).map((issue) => issue.name);

describe('TRUSTED_PROXY_PROVIDER="gcp-lb" (#134)', () => {
  it("takes the client hop the load balancer appended, not its own IP", () => {
    expect(gcp("203.0.113.7, 34.0.0.1")).toBe("203.0.113.7");
  });

  it("ignores hops the client sent itself", () => {
    expect(gcp("198.51.100.1, 198.51.100.2, 203.0.113.7, 34.0.0.1")).toBe(
      "203.0.113.7",
    );
    expect(gcp("not-an-ip, 2001:db8::7, 34.0.0.1")).toBe("2001:db8::7");
  });

  it("never trusts a single hop (no load balancer in front): socket address", () => {
    expect(gcp("203.0.113.7")).toBe("10.10.2.5");
    expect(gcp("203.0.113.7, garbage")).toBe("10.10.2.5");
    expect(gcp("203.0.113.7", null)).toBeNull();
  });

  it("falls back to the socket address without a usable header", () => {
    expect(gcp(null)).toBe("10.10.2.5");
    expect(gcp("garbage")).toBe("10.10.2.5");
  });

  it("differs from forwarded, which takes the rightmost hop", () => {
    expect(
      extractClientIp(
        new Headers({ "x-forwarded-for": "203.0.113.7, 34.0.0.1" }),
        { provider: "forwarded" },
      ),
    ).toBe("34.0.0.1");
  });

  it("is accepted by the production-config guard", () => {
    expect(problemNames("gcp-lb")).not.toContain("TRUSTED_PROXY_PROVIDER");
    expect(problemNames("gcp")).toContain("TRUSTED_PROXY_PROVIDER");
  });
});
