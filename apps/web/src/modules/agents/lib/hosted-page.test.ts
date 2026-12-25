import { describe, expect, it } from "vitest";

import { contrastRatio } from "../../../../widget/src/color";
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
      "--primary-hover-mix": "#f7f5f0",
      "--ring": "#ffffff",
    });
    expect(readBrandTheme("#000000")?.["--primary-foreground"]).toBe("#ffffff");
  });

  // The fill is `--color-primary-hover` (globals.css): 10% of the mix.
  it.each(["#767676", "#15803d", "#d32f2f", "#e11d48", "#ffc800", "#2b2788"])(
    "keeps the label of a %s button readable on hover",
    (brand) => {
      const theme = readBrandTheme(brand);
      const mix = theme?.["--primary-hover-mix"] ?? "";
      const hover = [1, 3, 5].reduce((hex, at) => {
        const part = (color: string) =>
          Number.parseInt(color.slice(at, at + 2), 16);
        const channel = Math.round(part(mix) * 0.1 + part(brand) * 0.9);
        return hex + channel.toString(16).padStart(2, "0");
      }, "#");
      expect(
        contrastRatio(hover, theme?.["--primary-foreground"] ?? ""),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );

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
