import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => vi.stubEnv("BETTER_AUTH_SECRET", "invite-token-test-secret"));

import { createInviteToken, isInviteTokenValid } from "../invite-token";

const EMAIL = "store@example.com";
const NOW = new Date("2026-12-24T12:00:00Z");
const later = (days: number) =>
  new Date(NOW.getTime() + days * 24 * 60 * 60 * 1000);

describe("invite token (issue #1030)", () => {
  const token = createInviteToken(EMAIL, NOW);

  it("is valid for its email in any case, for 30 days", () => {
    expect(isInviteTokenValid(" STORE@example.com ", token, NOW)).toBe(true);
    expect(isInviteTokenValid(EMAIL, token, later(29))).toBe(true);
    expect(isInviteTokenValid(EMAIL, token, later(30))).toBe(false);
  });

  it("cannot be moved to another email or date", () => {
    const [expiresAt, signature] = token.split(".");
    expect(isInviteTokenValid("other@example.com", token, NOW)).toBe(false);
    expect(
      isInviteTokenValid(EMAIL, `${Number(expiresAt) + 1}.${signature}`, NOW),
    ).toBe(false);
  });

  it.each([undefined, null, 1, "", ".", "x", {}])("refuses %o", (value) => {
    expect(isInviteTokenValid(EMAIL, value, NOW)).toBe(false);
  });
});
