import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { buildLlmsTxt } from "./machine-readable";

interface Marketing {
  product: { title: string; description: string };
  landing: Record<
    "hero" | "meta" | "share",
    { title: string; description?: string }
  >;
}

const read = (locale: string) =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../packages/i18n/src/translations/${locale}/marketing.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  ) as Marketing;

/** The approved wording (BRAND §1.2). Changing it is an owner decision. */
const APPROVED = {
  ar: {
    headline: "عميلك يسأل، وكيلك يرد",
    title: "بينون: وكيلك الذكي لخدمة عملائك",
    description:
      "وكيل ذكي على موقعك، يرد على عملائك من صفحات متجرك وياخذ طلبات المواعيد. جرّبه على متجرك بدون تسجيل.",
    share: "وكيل ذكي على موقعك: يجيب، ويمكنه حفظ رقم الجوال وتسجيل طلب الموعد",
  },
  en: {
    headline: "Customers ask. Your agent answers.",
    title: "Baynun: your AI agent for customer service",
    description:
      "An AI agent on your website that answers customers from your shop’s pages and takes appointment requests. Try it on your shop, no sign-up.",
    share:
      "An AI agent for your website: it answers, and it can save a mobile number and take an appointment request",
  },
} as const;

/** Markup and the non-breaking spaces that hold a phrase together. */
const plain = (text: string) =>
  text
    .replace(/<[^>]+>/g, "")
    .replaceAll("\u00a0", " ")
    .replace(/\s+/g, " ")
    .trim();

/** The page, its search result, share card and /llms.txt say one thing (#1057). */
describe("one message everywhere", () => {
  it.each(["ar", "en"] as const)("%s uses the approved wording", (locale) => {
    const { product, landing } = read(locale);
    const approved = APPROVED[locale];
    expect(plain(landing.hero.title)).toBe(approved.headline);
    expect(landing.meta.title).toBe(approved.title);
    expect(landing.meta.description).toBe(approved.description);
    expect(landing.share.title).toBe(approved.share);
    // Structured data, the web app manifest and pages without their own text.
    expect(product.description).toBe(approved.description);
  });

  it("/llms.txt opens with the same description", () => {
    const text = buildLlmsTxt({
      baseUrl: "https://baynun.example/",
      appName: "Baynun",
      pricesPublished: true,
      paymentsLive: false,
      apiRequestsPerMinute: 30,
    });
    expect(text).toContain(`> ${APPROVED.en.description}`);
    expect(text).not.toMatch(/other channels|start free/i);
  });
});
