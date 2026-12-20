import { describe, expect, it } from "vitest";

import {
  apiKeyExpiryStatus,
  apiKeyScopeOptions,
  toExpiresInDays,
} from "./api-key-scopes";

/** Issue #771: no Zapier-only scope to pick while the app is off. */
describe("apiKeyScopeOptions", () => {
  it("leaves out webhooks:manage while ZAPIER_ENABLED is off", () => {
    expect(apiKeyScopeOptions(false)).not.toContain("webhooks:manage");
    expect(apiKeyScopeOptions(false)).toContain("messages:send");
  });

  it("offers it once ZAPIER_ENABLED is on", () => {
    expect(apiKeyScopeOptions(true)).toContain("webhooks:manage");
  });
});

/** Issue #914: key expiry choices and list badges. */
describe("API key expiry", () => {
  const now = new Date("2027-01-10T00:00:00.000Z");

  it("maps the picker to expiresInDays", () => {
    expect(toExpiresInDays("30")).toBe(30);
    expect(toExpiresInDays("90")).toBe(90);
    expect(toExpiresInDays("365")).toBe(365);
    expect(toExpiresInDays("never")).toBeNull();
  });

  it("marks never, active, soon and expired keys", () => {
    expect(apiKeyExpiryStatus(null, now)).toBe("never");
    expect(apiKeyExpiryStatus("2027-03-01T00:00:00.000Z", now)).toBe("active");
    expect(apiKeyExpiryStatus("2027-01-15T00:00:00.000Z", now)).toBe("soon");
    expect(apiKeyExpiryStatus("2027-01-10T00:00:00.000Z", now)).toBe("expired");
    expect(apiKeyExpiryStatus("2026-12-01T00:00:00.000Z", now)).toBe("expired");
  });
});
