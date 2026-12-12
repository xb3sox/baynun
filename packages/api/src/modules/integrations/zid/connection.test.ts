import { describe, expect, it, vi } from "vitest";

import {
  getZidClientCredentials,
  getZidConfig,
  isZidConfigured,
  isZidFresh,
} from "./connection";
import { ZID_REFRESH_AFTER_MS, ZID_REFRESH_MARGIN_MS } from "./service";

// A worker container: the Zid app credentials, but no public URL.
vi.mock("../../../env", () => ({
  env: {
    ZID_CLIENT_ID: "client-id",
    ZID_CLIENT_SECRET: "client-secret",
    ZID_WEBHOOK_SECRET: "webhook-secret-value",
    URL: undefined,
  },
}));

describe("Zid app credentials", () => {
  it("refreshes tokens with the client id and secret alone", () => {
    expect(getZidClientCredentials()).toEqual({
      clientId: "client-id",
      clientSecret: "client-secret",
    });
  });

  it("still needs the public URL to start an install", () => {
    expect(isZidConfigured()).toBe(false);
    expect(() => getZidConfig()).toThrow(
      "Zid app credentials are not configured",
    );
  });
});

describe("Zid token freshness", () => {
  const now = 1_800_000_000_000;

  it("keeps young tokens that do not expire soon", () => {
    expect(
      isZidFresh({ expiresAt: now + 365 * 86_400_000, issuedAt: now }, now),
    ).toBe(true);
  });

  it("refreshes before the access tokens expire", () => {
    expect(
      isZidFresh(
        { expiresAt: now + ZID_REFRESH_MARGIN_MS - 1, issuedAt: now },
        now,
      ),
    ).toBe(false);
  });

  it("refreshes on a calendar, before the one-year refresh token dies", () => {
    expect(
      isZidFresh(
        {
          expiresAt: now + 2 * 365 * 86_400_000,
          issuedAt: now - ZID_REFRESH_AFTER_MS,
        },
        now,
      ),
    ).toBe(false);
  });
});
