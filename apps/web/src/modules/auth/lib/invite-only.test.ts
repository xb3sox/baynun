import { describe, expect, it } from "vitest";

import {
  authErrorPath,
  claimsInvitation,
  invitedRegisterPath,
  signupRefusedPath,
} from "./invite-only";

describe("invite-only register page (issue #1030)", () => {
  it("shows the waitlist to a plain visitor", () => {
    expect(claimsInvitation({})).toBe(false);
  });

  it.each([
    { email: "a@example.com" },
    { invitationId: "inv_1" },
    { invited: "1" },
    { email: "", invited: "1" },
    { email: "", invitationId: "inv_1" },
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
    expect(signupRefusedPath("")).toBe(
      "/auth/error?error=SIGNUP_INVITE_REQUIRED",
    );
    expect(authErrorPath()).toBe("/auth/error");
  });

  it("keeps the destination when a sign-up is refused", () => {
    const search = `?${new URLSearchParams({ redirectTo: "/demo/abc?x=1" })}`;
    const refused = new URL(signupRefusedPath(search), "http://x.test");
    expect(refused.searchParams.get("redirectTo")).toBe("/demo/abc?x=1");
    const returned = new URL(authErrorPath("/demo/abc?x=1"), "http://x.test");
    expect(returned.searchParams.get("redirectTo")).toBe("/demo/abc?x=1");
  });

  it("drops a destination outside the app", () => {
    expect(signupRefusedPath("?redirectTo=https%3A%2F%2Fevil.test")).toBe(
      "/auth/error?error=SIGNUP_INVITE_REQUIRED",
    );
  });
});
