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
    headline: "وكيل ذكي يردّ على عملائك، ويضع أمامك ما ينتظر متابعتك",
    title: "بَيْنُون: وكيل ذكي لخدمة العملاء على موقعك",
    description:
      "بَيْنُون وكيل ذكي على موقعك، يجيب عملاءك ويسجّل طلبات مواعيدهم، وفريقك يؤكدها ويكمل معهم.",
    share: "وكيل ذكي على موقعك: يجيب، ويمكنه حفظ رقم الجوال وتسجيل طلب الموعد",
  },
  en: {
    headline: "Your AI agent replies to customers. You see what needs you.",
    title: "Baynun: AI customer agent for your website",
    description:
      "An AI agent for your website. It answers from the information you add, can save contact details and take appointment requests, and your team confirms each one.",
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
