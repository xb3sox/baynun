import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { CLAIM_PATTERNS, claims } from "~/config/claims";

import { FAQ_ITEMS, faqAnswerKey, toPlainAnswer } from "./faq-items";

interface Marketing {
  landing: { faq: { items: Record<string, { q: string; a: string }> } };
}

const read = (locale: string) =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../../../packages/i18n/src/translations/${locale}/marketing.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  ) as Marketing;

/** Words that would state a residency or PDPL claim we cannot back yet. */
const CLAIMS = [
  CLAIM_PATTERNS.pdplReviewed,
  /\b(comply|compli(ant|es|ance))\b/i,
  /\bcertified\b/i,
  /\b(hosted|stored|kept|located|resides?)\b[^.]*\bin\b/i,
  /متوافق/,
  /متثل/,
  /(محفوظة|مخزّ?نة|مستضافة) (في|داخل)/,
  /معتمد/,
  /مستضاف/,
];

/** No longer asked; its texts wait to be deleted from the translations. */
const RETIRED = ["handoff"];

describe("landing FAQ", () => {
  it.each([
    "We comply with PDPL",
    "Baynun is PDPL compliant",
    "Our PDPL compliance is complete",
    "Your data is hosted on servers in Saudi Arabia",
    "Data is stored locally in the Kingdom",
    "نمتثل لنظام حماية البيانات الشخصية",
    "بينون متوافق مع النظام",
    "بياناتك محفوظة داخل المملكة",
  ])("claims guard catches %j", (sentence) => {
    expect(CLAIMS.some((claim) => claim.test(sentence))).toBe(true);
  });

  it("asks the five approved questions, in order (BRAND §1.2)", () => {
    expect(FAQ_ITEMS).toEqual([
      "whatsapp",
      "dialect",
      "install",
      "wrong",
      "booking",
    ]);
  });

  it("whatsapp answer follows whatsappLive", () => {
    const off = { ...claims, whatsappLive: false };
    const on = { ...claims, whatsappLive: true };
    expect(faqAnswerKey("whatsapp", off)).toBe("landing.faq.items.whatsapp.a");
    expect(faqAnswerKey("whatsapp", on)).toBe(
      "landing.faq.items.whatsapp.aLive",
    );
  });

  describe.each(["ar", "en"])("%s", (locale) => {
    const items = read(locale).landing.faq.items;

    it("has a question and answer for every item, and nothing else", () => {
      expect(Object.keys(items).sort()).toEqual(
        [...FAQ_ITEMS, ...RETIRED].sort(),
      );
      for (const item of FAQ_ITEMS) {
        expect(items[item]?.q.trim()).toBeTruthy();
        expect(items[item]?.a.trim()).toBeTruthy();
      }
    });

    it("claims no PDPL review or data residency in any answer", () => {
      for (const item of FAQ_ITEMS) {
        const text = `${items[item]!.q} ${toPlainAnswer(items[item]!.a)}`;
        for (const claim of CLAIMS) expect(text).not.toMatch(claim);
      }
    });
  });
});
