import { describe, expect, it } from "vitest";

import {
  buildHelpdeskWebhookUrl,
  EMPTY_HELPDESK_DRAFT,
  helpdeskConnectBody,
  isHelpdeskProvider,
  normalizeAccountId,
  validateHelpdeskDraft,
} from "./helpdesk";

import type { HelpdeskDraft } from "./helpdesk";

const zendesk: HelpdeskDraft = {
  provider: "zendesk",
  accountId: " https://Acme.zendesk.com/agent ",
  email: " agent@acme.test ",
  apiToken: " zd-token-123 ",
  webhookSecret: "",
};

describe("helpdesk account ids", () => {
  it("accepts a subdomain or a pasted address, like the API", () => {
    expect(normalizeAccountId("zendesk", "acme")).toBe("acme");
    expect(normalizeAccountId("zendesk", "https://Acme.zendesk.com/x")).toBe(
      "acme",
    );
    expect(normalizeAccountId("freshdesk", "acme.freshdesk.com")).toBe("acme");
    expect(normalizeAccountId("hubspot", " 48807704 ")).toBe("48807704");
  });

  it("refuses anything that could point elsewhere", () => {
    expect(normalizeAccountId("zendesk", "evil.example.com")).toBeNull();
    expect(normalizeAccountId("freshdesk", "acme.zendesk.com")).toBeNull();
    expect(normalizeAccountId("zendesk", "-acme")).toBeNull();
    expect(normalizeAccountId("hubspot", "acme")).toBeNull();
    expect(normalizeAccountId("hubspot", "1".repeat(21))).toBeNull();
  });

  it("knows its providers", () => {
    expect(isHelpdeskProvider("hubspot")).toBe(true);
    expect(isHelpdeskProvider("chatwoot")).toBe(false);
  });
});

describe("helpdesk draft", () => {
  it("asks for every required field", () => {
    expect(validateHelpdeskDraft(EMPTY_HELPDESK_DRAFT)).toEqual({
      accountId: "required",
      email: "required",
      apiToken: "required",
    });
    expect(
      validateHelpdeskDraft({
        ...EMPTY_HELPDESK_DRAFT,
        provider: "hubspot",
        accountId: "acme",
        apiToken: "pat-na1-123456",
      }),
    ).toEqual({ accountId: "invalid" });
  });

  it("needs a long shared secret for Freshdesk only", () => {
    expect(
      validateHelpdeskDraft({ ...zendesk, webhookSecret: "12345678" }),
    ).toEqual({});
    expect(
      validateHelpdeskDraft({
        ...zendesk,
        provider: "freshdesk",
        accountId: "acme",
        webhookSecret: "12345678",
      }),
    ).toEqual({ webhookSecret: "short" });
    expect(
      validateHelpdeskDraft({ ...zendesk, email: "not-an-email" }),
    ).toEqual({ email: "invalid" });
  });

  it("builds the API body: email for Zendesk only, no empty secret", () => {
    expect(helpdeskConnectBody(zendesk)).toEqual({
      provider: "zendesk",
      accountId: "https://Acme.zendesk.com/agent",
      email: "agent@acme.test",
      apiToken: "zd-token-123",
    });
    expect(
      helpdeskConnectBody({
        ...zendesk,
        provider: "hubspot",
        accountId: "48807704",
        webhookSecret: " client-secret ",
      }),
    ).toEqual({
      provider: "hubspot",
      accountId: "48807704",
      apiToken: "zd-token-123",
      webhookSecret: "client-secret",
    });
  });

  it("joins the public URL and the webhook path", () => {
    expect(
      buildHelpdeskWebhookUrl(
        "https://app.baynun.test/",
        "/api/escalation/webhooks/helpdesk/abc",
      ),
    ).toBe("https://app.baynun.test/api/escalation/webhooks/helpdesk/abc");
  });
});
