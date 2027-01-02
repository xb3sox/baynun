import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { contrastRatio } from "../../../../widget/src/color";
import { DEFAULT_WIDGET_COLOR } from "../appearance/appearance";
import {
  DEFAULT_BRAND,
  hostedAgentPublicSchema,
  hostedChatTitle,
  hostedConversationSchema,
  hostedChatLocaleRedirect,
  ogNameLayout,
  readBrandTheme,
} from "./hosted-page";

const locales = ["ar", "en"] as const;
const widgetCss = readFileSync(
  new URL("../../../../widget/src/styles.css", import.meta.url),
  "utf8",
);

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

  it("takes the business name, and does without one", () => {
    const agent = { id: "agent", name: "Support", slug: "support" };
    expect(
      hostedConversationSchema.parse({
        agent: { ...agent, workspaceName: "Rose Corner" },
      }).agent.workspaceName,
    ).toBe("Rose Corner");
    expect(hostedConversationSchema.safeParse({ agent }).success).toBe(true);
  });

  it("keeps opening hours, and never lets them stop the chat", () => {
    const agent = { id: "agent", name: "Support", slug: "support" };
    const businessHoursStatus = {
      isOpen: false,
      outOfHoursMessage: "Back on Sunday.",
    };
    expect(
      hostedConversationSchema.parse({
        agent: { ...agent, businessHoursStatus },
      }).agent.businessHoursStatus,
    ).toEqual(businessHoursStatus);
    const odd = hostedConversationSchema.safeParse({
      agent: { ...agent, businessHoursStatus: { isOpen: "no" } },
    });
    expect(odd.success).toBe(true);
    expect(odd.data?.agent.businessHoursStatus).toBeUndefined();
  });
});

describe("the business in the page title", () => {
  it("follows the agent's name, unless it is the same", () => {
    expect(hostedChatTitle({ name: "Noura", workspaceName: "Rose" })).toBe(
      "\u2068Noura\u2069 | \u2068Rose\u2069",
    );
    expect(hostedChatTitle({ name: "Rose", workspaceName: " rose " })).toBe(
      "Rose",
    );
    expect(hostedChatTitle({ name: "Noura" })).toBe("Noura");
  });
});

describe("brand theme", () => {
  it("has the widget's own colour for a business that chose none", () => {
    expect(DEFAULT_BRAND).toContain(
      `[--primary:${DEFAULT_WIDGET_COLOR.toLowerCase()}]`,
    );
    expect(widgetCss).toContain(`--p: ${DEFAULT_WIDGET_COLOR.toLowerCase()};`);
    const [, dark] = /data-t="dark"[^}]*--p: (#\w+);/.exec(widgetCss) ?? [];
    expect(DEFAULT_BRAND).toContain(`dark:[--primary:${dark}]`);
  });

  it("uses the widget's primary colour with a readable foreground", () => {
    expect(readBrandTheme("#ffffff")).toEqual({
      "--primary": "#ffffff",
      "--primary-foreground": "#141416",
      "--primary-hover-mix": "#f7f5f0",
      // The brand fills; it never outlines, so focus stays visible.
      "--ring": "var(--foreground)",
      // White on the white page needs an edge, on the dark one it does not.
      "--brand-edge": "var(--input)",
      "--brand-edge-dark": "transparent",
    });
    expect(readBrandTheme("#000000")).toMatchObject({
      "--primary-foreground": "#ffffff",
      "--brand-edge": "transparent",
      "--brand-edge-dark": "var(--input)",
    });
  });

  it("darkens only a colour that no text can be read on", () => {
    expect(readBrandTheme("#777777")?.["--primary"]).toBe("#707070");
    expect(readBrandTheme("#facc15")?.["--primary"]).toBe("#facc15");
  });

  // The fill is `--color-primary-hover` (globals.css): 10% of the mix.
  it.each([
    "#767676",
    "#777777",
    "#15803d",
    "#d32f2f",
    "#e11d48",
    "#ffc800",
    "#2b2788",
  ])("keeps the label of a %s button readable on hover", (brand) => {
    const theme = readBrandTheme(brand);
    const mix = theme?.["--primary-hover-mix"] ?? "";
    const fill = theme?.["--primary"] ?? "";
    const hover = [1, 3, 5].reduce((hex, at) => {
      const part = (color: string) =>
        Number.parseInt(color.slice(at, at + 2), 16);
      const channel = Math.round(part(mix) * 0.1 + part(fill) * 0.9);
      return hex + channel.toString(16).padStart(2, "0");
    }, "#");
    expect(
      contrastRatio(hover, theme?.["--primary-foreground"] ?? ""),
    ).toBeGreaterThanOrEqual(4.5);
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
