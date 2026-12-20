import { describe, expect, it } from "vitest";

import { comparisons, getComparison, localize } from "@workspace/cms";

import { buildComparisonJsonLd } from "./json-ld";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

describe.each(comparisons)("comparison data ($slug)", (comparison) => {
  const host = new URL(comparison.competitor.url).hostname;

  it.each(comparison.rows)(
    "sources the competitor claim in row $id",
    ({ competitor }) => {
      const source = new URL(competitor.source.url);
      expect(source.protocol).toBe("https:");
      expect(source.hostname).toBe(host);
      expect(competitor.source.retrievedAt).toMatch(ISO_DATE);
      expect(Number.isNaN(Date.parse(competitor.source.retrievedAt))).toBe(
        false,
      );
      expect(competitor.value.ar.trim()).not.toBe("");
      expect(competitor.value.en.trim()).not.toBe("");
    },
  );

  it("covers pricing, languages, WhatsApp, inbox and data location", () => {
    expect(comparison.rows.map(({ id }) => id)).toEqual([
      "pricing",
      "languages",
      "whatsapp",
      "inbox",
      "data",
    ]);
  });

  it("has migration steps and an FAQ in both languages", () => {
    expect(comparison.migration.length).toBeGreaterThan(0);
    expect(comparison.faq.length).toBeGreaterThan(0);
    for (const item of comparison.faq) {
      expect(item.question.ar && item.answer.ar).toBeTruthy();
      expect(item.question.en && item.answer.en).toBeTruthy();
    }
  });
});

describe("Chatbase pages", () => {
  const chatbase = getComparison("chatbase");

  it("titles both pages as a Chatbase alternative", () => {
    expect(chatbase).not.toBeNull();
    for (const page of [chatbase!.compare, chatbase!.alternatives]) {
      expect(localize(page.title, "ar")).toContain("بديل Chatbase");
      expect(localize(page.title, "en")).toContain("Chatbase alternative");
    }
  });

  it.each(["ar", "en"])("builds breadcrumb and FAQ JSON-LD (%s)", (locale) => {
    const graph = buildComparisonJsonLd({
      url: `https://baynun.example/${locale}/compare/chatbase`,
      locale,
      breadcrumbs: [
        { name: "Home", url: `https://baynun.example/${locale}` },
        {
          name: localize(chatbase!.compare.title, locale),
          url: `https://baynun.example/${locale}/compare/chatbase`,
        },
      ],
      faq: chatbase!.faq.map((item) => ({
        question: localize(item.question, locale),
        answer: localize(item.answer, locale),
      })),
    })["@graph"];

    expect(graph.map((node) => node["@type"])).toEqual([
      "BreadcrumbList",
      "FAQPage",
    ]);
    const [breadcrumb, faq] = graph;
    expect(breadcrumb.itemListElement.map((item) => item.position)).toEqual([
      1, 2,
    ]);
    expect(faq.mainEntity).toHaveLength(chatbase!.faq.length);
  });
});
