import { describe, expect, it } from "vitest";

import {
  claimsInvitation,
  invitedRegisterPath,
  SIGNUP_REFUSED_PATH,
} from "./invite-only";

describe("invite-only register page (issue #1030)", () => {
  it("shows the waitlist to a plain visitor", () => {
    expect(claimsInvitation({})).toBe(false);
  });

  it.each([
    { email: "a@example.com" },
    { invitationId: "inv_1" },
    { invited: "1" },
  ])("shows the form for %o", (params) => {
    expect(claimsInvitation(params)).toBe(true);
  });

  it("keeps the destination on the invitation link", () => {
    const url = new URL(invitedRegisterPath("/demo/abc"), "http://x.test");
    expect(url.pathname).toBe("/auth/register");
    expect(url.searchParams.get("redirectTo")).toBe("/demo/abc");
    expect(claimsInvitation(Object.fromEntries(url.searchParams))).toBe(true);
  });

  it("sends a refused sign-up where a provider returns", () => {
    expect(SIGNUP_REFUSED_PATH).toBe(
      "/auth/error?error=SIGNUP_INVITE_REQUIRED",
    );
  });
});
