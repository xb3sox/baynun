import { describe, expect, it } from "vitest";

import { invitationSignInParams } from "./sign-in-params";

describe("invitationSignInParams", () => {
  it("leads back to the invitation, without the token in the way back", () => {
    const params = invitationSignInParams({
      invitationId: "1",
      email: "a+b@example.com",
      inviteToken: "secret",
    });
    expect(Object.fromEntries(params)).toEqual({
      invitationId: "1",
      email: "a+b@example.com",
      inviteToken: "secret",
      redirectTo: "/auth/join?invitationId=1&email=a%2Bb%40example.com",
    });
  });

  it("leaves out what the link does not have", () => {
    expect(
      Object.fromEntries(invitationSignInParams({ invitationId: "1" })),
    ).toEqual({ invitationId: "1", redirectTo: "/auth/join?invitationId=1" });
  });
});
