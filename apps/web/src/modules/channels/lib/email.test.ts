import { describe, expect, it } from "vitest";

import {
  buildEmailInboundUrl,
  emailReplyOf,
  validateEmailInboxDraft,
} from "./email";
import { channelsErrorKey } from "./state";

describe("email channel helpers", () => {
  it("builds the inbound parse URL from the public URL and the token", () => {
    expect(buildEmailInboundUrl("https://app.baynun.test/", "tok_123")).toBe(
      "https://app.baynun.test/api/channels/email/inbound/tok_123",
    );
    expect(buildEmailInboundUrl(" http://localhost:3000 ", "abc")).toBe(
      "http://localhost:3000/api/channels/email/inbound/abc",
    );
  });

  it("reads the email reply state of a stored message", () => {
    expect(emailReplyOf(null)).toBeNull();
    expect(emailReplyOf({})).toBeNull();
    expect(emailReplyOf({ email: { state: "weird" } })).toBeNull();
    // Inbound emails carry `email` metadata too, but no reply state.
    expect(emailReplyOf({ email: { from: "a@b.co" } })).toBeNull();
    expect(emailReplyOf({ email: { state: "draft", to: "a@b.co" } })).toEqual({
      state: "draft",
      to: "a@b.co",
      lastError: null,
    });
    expect(
      emailReplyOf({
        email: { state: "draft", to: "a@b.co", lastError: "Error" },
      }),
    ).toEqual({ state: "draft", to: "a@b.co", lastError: "Error" });
    expect(emailReplyOf({ email: { state: "sent" } })).toEqual({
      state: "sent",
      to: null,
      lastError: null,
    });
  });

  it("validates the new inbox form", () => {
    expect(validateEmailInboxDraft({ agentId: "", address: "" })).toEqual({
      agentId: "required",
      address: "required",
    });
    expect(
      validateEmailInboxDraft({ agentId: "a1", address: "not-an-email" }),
    ).toEqual({ address: "invalid" });
    expect(
      validateEmailInboxDraft({
        agentId: "a1",
        address: " Support <help@shop.sa> ",
      }),
    ).toEqual({});
    expect(
      validateEmailInboxDraft({ agentId: "a1", address: "help@shop.sa" }),
    ).toEqual({});
  });

  it("maps a taken support address", () => {
    expect(channelsErrorKey({ status: 409, code: "email.address_taken" })).toBe(
      "addressTaken",
    );
    expect(
      channelsErrorKey({ status: 400, code: "email.invalid_address" }),
    ).toBe("invalidAddress");
  });
});
