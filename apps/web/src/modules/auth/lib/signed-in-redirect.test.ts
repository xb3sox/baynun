import { describe, expect, it } from "vitest";

import { signedInRedirect } from "./signed-in-redirect";

const user = { email: "me@baynun.test", isAnonymous: false };

describe("signedInRedirect", () => {
  it.each([
    [undefined, "/setup"],
    ["", "/setup"],
    ["/dashboard/settings", "/dashboard/settings"],
    ["/en/dashboard/acme?tab=1", "/en/dashboard/acme?tab=1"],
    ["/en/auth/join?invitationId=1", "/en/auth/join?invitationId=1"],
    // Back to the login page would loop.
    ["/auth/login", "/setup"],
    ["/ar/auth/login?redirectTo=%2Fx", "/setup"],
    ["/en/auth/register", "/setup"],
    // Off-site targets never leave the app.
    ["//evil.com", "/setup"],
    ["https://evil.com/path", "/setup"],
  ])("sends %j to %j", (redirectTo, expected) => {
    expect(signedInRedirect({ user, redirectTo })).toBe(expected);
  });

  it("keeps signed-out and anonymous visitors on the login page", () => {
    expect(signedInRedirect({ user: undefined })).toBeUndefined();
    expect(
      signedInRedirect({ user: { ...user, isAnonymous: true } }),
    ).toBeUndefined();
  });

  it("keeps a user asked to sign in as another account on the page", () => {
    // The invitation email-mismatch page links here with the invited email.
    expect(
      signedInRedirect({
        user,
        email: "invited@baynun.test",
        redirectTo: "/auth/join?invitationId=1",
      }),
    ).toBeUndefined();
    expect(
      signedInRedirect({ user, email: "ME@baynun.test", redirectTo: "/x" }),
    ).toBe("/x");
  });
});
