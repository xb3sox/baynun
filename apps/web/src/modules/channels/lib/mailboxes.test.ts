import { describe, expect, it } from "vitest";

import {
  isConsentUrl,
  mailboxNeedsReconnect,
  mailboxOutcomeOf,
  withoutMailboxOutcome,
} from "./mailboxes";

describe("mailbox sign-in outcome (#523)", () => {
  it("reads the outcome and provider the API's callback added", () => {
    expect(
      mailboxOutcomeOf(new URLSearchParams("mailbox=connected&provider=gmail")),
    ).toEqual({ status: "connected", provider: "gmail" });
    expect(
      mailboxOutcomeOf(new URLSearchParams("mailbox=taken&provider=outlook")),
    ).toEqual({ status: "taken", provider: "outlook" });
  });

  it("ignores anything it does not know", () => {
    expect(mailboxOutcomeOf(new URLSearchParams(""))).toBe(null);
    expect(
      mailboxOutcomeOf(new URLSearchParams("mailbox=owned&provider=gmail")),
    ).toBe(null);
    expect(
      mailboxOutcomeOf(new URLSearchParams("mailbox=connected&provider=yahoo")),
    ).toBe(null);
  });

  it("drops only its own params once shown", () => {
    expect(
      withoutMailboxOutcome("tab=email&mailbox=failed&provider=gmail"),
    ).toBe("tab=email");
  });

  it("asks for a new sign-in only when access was revoked", () => {
    expect(
      mailboxNeedsReconnect({
        status: "disabled",
        disabledReason: "token_revoked",
      }),
    ).toBe(true);
    expect(
      mailboxNeedsReconnect({ status: "connected", disabledReason: null }),
    ).toBe(false);
  });
});

describe("consent URL (#523)", () => {
  it("follows only Google's and Microsoft's consent screens over https", () => {
    expect(
      isConsentUrl("https://accounts.google.com/o/oauth2/v2/auth?x=1"),
    ).toBe(true);
    expect(
      isConsentUrl(
        "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
      ),
    ).toBe(true);
    expect(isConsentUrl("http://accounts.google.com/o/oauth2/v2/auth")).toBe(
      false,
    );
    expect(isConsentUrl("https://accounts.google.com.evil.example/")).toBe(
      false,
    );
    expect(isConsentUrl("javascript:alert(1)")).toBe(false);
  });
});
