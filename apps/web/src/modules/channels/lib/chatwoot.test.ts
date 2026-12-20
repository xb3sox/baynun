import { describe, expect, it } from "vitest";

import {
  buildChatwootBotWebhookUrl,
  buildChatwootCredentialsPatch,
  validateChatwootBotDraft,
  validateChatwootCredentialsDraft,
} from "./chatwoot";
import { channelsErrorKey } from "./state";

const VALID = {
  agentId: "agent_1",
  baseUrl: "https://app.chatwoot.com",
  chatwootAccountId: "42",
  accessToken: "bot-token-123456",
  webhookSecret: "",
};

describe("Chatwoot Agent Bot helpers", () => {
  it("builds the bot webhook URL from the public URL and the token", () => {
    expect(buildChatwootBotWebhookUrl("https://app.baynun.test/", "tok")).toBe(
      "https://app.baynun.test/api/channels/chatwoot/bot/tok",
    );
  });

  it("accepts a complete draft; the webhook secret is optional", () => {
    expect(validateChatwootBotDraft(VALID)).toEqual({});
    expect(
      validateChatwootBotDraft({ ...VALID, webhookSecret: "signing-secret" }),
    ).toEqual({});
  });

  it("flags missing and invalid fields", () => {
    expect(
      validateChatwootBotDraft({
        agentId: "",
        baseUrl: "",
        chatwootAccountId: "",
        accessToken: "",
        webhookSecret: "",
      }),
    ).toEqual({
      agentId: "required",
      baseUrl: "required",
      chatwootAccountId: "required",
      accessToken: "required",
    });
    expect(
      validateChatwootBotDraft({
        ...VALID,
        baseUrl: "http://chatwoot.example.com",
        chatwootAccountId: "acme",
        accessToken: "short",
        webhookSecret: "line\nbreak-secret",
      }),
    ).toEqual({
      baseUrl: "invalid",
      chatwootAccountId: "invalid",
      accessToken: "secretShort",
      webhookSecret: "secretInvalid",
    });
    expect(
      validateChatwootBotDraft({
        ...VALID,
        baseUrl: "https://user:pass@chatwoot.example.com",
      }),
    ).toEqual({ baseUrl: "invalid" });
  });

  it("replaces only the credentials typed in", () => {
    const empty = { accessToken: "", webhookSecret: "" };
    expect(validateChatwootCredentialsDraft(empty)).toEqual({
      accessToken: "required",
    });
    expect(
      validateChatwootCredentialsDraft({ ...empty, webhookSecret: "short" }),
    ).toEqual({ webhookSecret: "secretShort" });
    expect(
      validateChatwootCredentialsDraft({
        accessToken: " new-bot-token-1 ",
        webhookSecret: "",
      }),
    ).toEqual({});
    expect(
      buildChatwootCredentialsPatch({
        accessToken: " new-bot-token-1 ",
        webhookSecret: "",
      }),
    ).toEqual({ accessToken: "new-bot-token-1" });
    expect(
      buildChatwootCredentialsPatch({
        accessToken: "",
        webhookSecret: "new-signing-secret",
      }),
    ).toEqual({ webhookSecret: "new-signing-secret" });
  });

  it("maps the bot API errors to their messages", () => {
    expect(channelsErrorKey({ code: "chatwoot_bot.account_taken" })).toBe(
      "chatwootTaken",
    );
    expect(channelsErrorKey({ code: "chatwoot_bot.invalid_url" })).toBe(
      "chatwootUrl",
    );
  });
});
