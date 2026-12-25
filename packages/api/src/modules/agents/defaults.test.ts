import { describe, expect, it } from "vitest";

import {
  detectAgentLanguage,
  loadAgentLanguageCatalog,
  resolveLanguageSwitch,
} from "./defaults";

const LEGACY = { systemPrompt: "legacy", refusalPhrase: "legacy" };

/**
 * How stored instructions opened while they still called the agent an
 * assistant (before #1060), next to how the same default opens today.
 */
const STORED = [
  ["ar", "أنت مساعد خدمة العملاء لهذا", "أنت وكيل خدمة العملاء لهذا"],
  [
    "en",
    "You are the customer support assistant for this",
    "You are the customer support agent for this",
  ],
  ["ar", "أنت مساعد خدمة العملاء لدى", "أنت وكيل خدمة العملاء لدى"],
  ["ar", "أنت مساعد خدمة العملاء في متجر", "أنت وكيل خدمة العملاء في متجر"],
  ["ar", "أنت مساعد الاستقبال في", "أنت وكيل الاستقبال في"],
  [
    "ar",
    "أنت مساعد {{company_name}} العقاري",
    "أنت وكيل خدمة العملاء في المكتب العقاري {{company_name}}",
  ],
  [
    "ar",
    "أنت مساعد {{company_name}}",
    "أنت وكيل خدمة العملاء لدى {{company_name}}",
  ],
  [
    "en",
    "You are the customer service assistant for",
    "You are the customer service agent for",
  ],
  [
    "en",
    "You are the reception assistant at",
    "You are the reception agent at",
  ],
  [
    "en",
    "You are the property assistant for {{company_name}}",
    "You are the customer service agent for {{company_name}}, a property business",
  ],
  [
    "en",
    "You are the assistant for {{company_name}}",
    "You are the customer service agent for {{company_name}}",
  ],
] as const;

describe("agent instructions stored with an older wording", () => {
  it.each(STORED)(
    "still count as untouched (%s: %s)",
    async (language, before, today) => {
      const catalog = await loadAgentLanguageCatalog(LEGACY);
      const other = language === "ar" ? "en" : "ar";
      const variants = [catalog.defaults, ...catalog.templates].filter(
        (variant) => variant[language].systemPrompt.startsWith(today),
      );
      expect(variants).not.toHaveLength(0);

      for (const variant of variants) {
        const systemPrompt =
          before + variant[language].systemPrompt.slice(today.length);
        const current = {
          systemPrompt,
          refusalPhrase: "custom",
          suggestedPrompts: ["custom"],
        };
        expect(resolveLanguageSwitch(catalog, other, current)).toEqual({
          systemPrompt: variant[other].systemPrompt,
        });
        expect(detectAgentLanguage(catalog, current)).toBe(language);
      }
    },
  );

  it("keeps instructions the owner wrote, whatever they open with", async () => {
    const catalog = await loadAgentLanguageCatalog(LEGACY);
    expect(
      resolveLanguageSwitch(catalog, "en", {
        systemPrompt: "أنت مساعد خدمة العملاء لدى متجري. أجب باختصار.",
        refusalPhrase: "custom",
        suggestedPrompts: ["custom"],
      }),
    ).toEqual({});
  });
});
