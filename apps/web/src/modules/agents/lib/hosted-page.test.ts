import { describe, expect, it } from "vitest";

import {
  hostedAgentPublicSchema,
  hostedConversationSchema,
  hostedChatLocaleRedirect,
  ogNameLayout,
  readBrandTheme,
} from "./hosted-page";

const locales = ["ar", "en"] as const;

describe("hosted chat page language", () => {
  it("sends an Arabic agent opened in English to the Arabic page", () => {
    expect(
      hostedChatLocaleRedirect({
        locale: "en",
        agentLanguage: "ar",
        locales,
        segments: ["acme", "support bot"],
        search: "?embed=1",
      }),
    ).toBe("/ar/chat/acme/support%20bot?embed=1");
  });

  it("stays when the page already follows the agent", () => {
    expect(
      hostedChatLocaleRedirect({
        locale: "ar",
        agentLanguage: "ar",
        locales,
        segments: ["acme", "bot"],
      }),
    ).toBeNull();
  });

  it("stays when the agent has no supported language", () => {
    for (const agentLanguage of [undefined, null, "fr"]) {
      expect(
        hostedChatLocaleRedirect({
          locale: "en",
          agentLanguage,
          locales,
          segments: ["acme", "bot"],
        }),
      ).toBeNull();
    }
  });
});

describe("hosted agent public shape", () => {
  it("reads the name and language, tolerating missing branding", () => {
    expect(
      hostedAgentPublicSchema.parse({
        agent: { name: "Sara", branding: { language: "ar" }, extra: 1 },
      }),
    ).toEqual({ agent: { name: "Sara", branding: { language: "ar" } } });
    expect(
      hostedAgentPublicSchema.safeParse({ agent: { name: "Sara" } }).success,
    ).toBe(true);
  });
});

describe("public chat bootstrap", () => {
  it("sends only visitor data and keeps form requirements and language", () => {
    const agent = {
      id: "agent",
      name: "Support",
      slug: "support",
      preChatForm: { fields: [{ key: "email", required: true }] },
      branding: { language: "ar", primaryColor: "#112233" },
      suggestedPrompts: ["Returns"],
    };
    expect(
      hostedConversationSchema.parse({
        agent: { ...agent, systemPrompt: "private", workspaceId: "private" },
      }),
    ).toEqual({ agent });
    expect(
      hostedConversationSchema.safeParse({ agent: { name: "Support" } })
        .success,
    ).toBe(false);
  });
});

describe("brand theme", () => {
  it("uses the widget's primary colour with a readable foreground", () => {
    expect(readBrandTheme("#ffffff")).toEqual({
      "--primary": "#ffffff",
      "--primary-foreground": "#141416",
      "--ring": "#ffffff",
    });
    expect(readBrandTheme("#000000")?.["--primary-foreground"]).toBe("#ffffff");
  });

  it("ignores anything that is not a hex colour", () => {
    expect(readBrandTheme(undefined)).toBeUndefined();
    expect(readBrandTheme("red; background:url(x)")).toBeUndefined();
  });
});

describe("share image name layout", () => {
  it("lays out Arabic words right to left, one box per word", () => {
    expect(ogNameLayout("مساعد  وصيل")).toEqual({
      words: ["مساعد", "وصيل"],
      isRtl: true,
    });
  });

  it("keeps Latin names left to right", () => {
    expect(ogNameLayout("Acme Support")).toEqual({
      words: ["Acme", "Support"],
      isRtl: false,
    });
  });
});
