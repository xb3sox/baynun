import { describe, expect, it } from "vitest";

import { isBlockedByTwoFactorPolicy } from "../utils";

describe("isBlockedByTwoFactorPolicy (issue #151)", () => {
  it("blocks owners and admins without 2FA when the policy is on", () => {
    for (const role of ["owner", "admin", "member,admin"]) {
      expect(
        isBlockedByTwoFactorPolicy({
          required: true,
          role,
          twoFactorEnabled: false,
        }),
      ).toBe(true);
    }
  });

  it("lets owners and admins with 2FA through", () => {
    expect(
      isBlockedByTwoFactorPolicy({
        required: true,
        role: "owner",
        twoFactorEnabled: true,
      }),
    ).toBe(false);
  });

  it("does nothing when the policy is off (default)", () => {
    expect(
      isBlockedByTwoFactorPolicy({
        required: false,
        role: "owner",
        twoFactorEnabled: false,
      }),
    ).toBe(false);
    expect(
      isBlockedByTwoFactorPolicy({
        required: false,
        role: "admin",
        twoFactorEnabled: null,
      }),
    ).toBe(false);
  });

  it("never blocks the member role", () => {
    expect(
      isBlockedByTwoFactorPolicy({
        required: true,
        role: "member",
        twoFactorEnabled: false,
      }),
    ).toBe(false);
  });
});
