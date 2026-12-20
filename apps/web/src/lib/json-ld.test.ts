import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { FAQ_ITEMS, toPlainAnswer } from "~/modules/marketing/home/faq-items";

import {
  buildArticleJsonLd,
  buildBreadcrumbJsonLd,
  buildPricingJsonLd,
  buildLandingJsonLd,
} from "./json-ld";

interface Marketing {
  product: { title: string; description: string };
  landing: {
    meta: { title: string; description: string };
    faq: { items: Record<string, { q: string; a: string }> };
  };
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

const build = (locale: string) => {
  const m = read(locale);
  return buildLandingJsonLd({
    base: "https://baynun.example",
    url: `https://baynun.example/${locale}`,
    locale,
    locales: ["ar", "en"],
    name: m.product.title,
    title: m.landing.meta.title,
    description: m.landing.meta.description,
    productDescription: m.product.description,
    faq: FAQ_ITEMS.map((item) => ({
      question: m.landing.faq.items[item]!.q,
      answer: m.landing.faq.items[item]!.a,
    })),
  });
};

describe.each(["ar", "en"])("landing JSON-LD (%s)", (locale) => {
  const graph = build(locale)["@graph"];

  it("keeps the organization, site, page and product, and adds the FAQ", () => {
    expect(graph.map((node) => node["@type"])).toEqual([
      "Organization",
      "WebSite",
      "WebPage",
      "SoftwareApplication",
      "FAQPage",
    ]);
  });

  it("states no prices, offers, ratings or reviews", () => {
    const json = JSON.stringify(graph);
    for (const forbidden of ["offers", "price", "aggregateRating", "review"]) {
      expect(json).not.toContain(`"${forbidden}`);
    }
  });

  it("FAQ mirrors the visible FAQ: same items, same text, plain answers", () => {
    const faq = graph.find((node) => node["@type"] === "FAQPage") as {
      mainEntity: { name: string; acceptedAnswer: { text: string } }[];
    };
    const items = read(locale).landing.faq.items;

    expect(faq.mainEntity).toHaveLength(FAQ_ITEMS.length);
    faq.mainEntity.forEach((entity, i) => {
      const item = items[FAQ_ITEMS[i]!]!;
      expect(entity.name).toBe(item.q);
      // Only the link markup differs from what the page shows.
      expect(entity.acceptedAnswer.text).toBe(toPlainAnswer(item.a));
      expect(entity.acceptedAnswer.text).not.toMatch(/[<>]/);
    });
  });
});

const organization = (contactEmail: string | null) =>
  buildLandingJsonLd({
    base: "https://baynun.example",
    url: "https://baynun.example/en",
    locale: "en",
    locales: ["ar", "en"],
    name: "Baynun",
    title: "Baynun",
    description: "d",
    productDescription: "p",
    faq: [],
    contactEmail,
  })["@graph"][0];

describe("landing JSON-LD contact point", () => {
  it("adds the support inbox the footer shows", () => {
    expect(organization("support@baynun.example")).toMatchObject({
      contactPoint: [
        {
          "@type": "ContactPoint",
          contactType: "customer support",
          email: "support@baynun.example",
          availableLanguage: ["ar", "en"],
        },
      ],
    });
  });

  it("omits the contact point when no inbox is set", () => {
    expect(organization(null)).not.toHaveProperty("contactPoint");
  });
});

describe("breadcrumb JSON-LD", () => {
  it("numbers the trail from 1 and links every crumb", () => {
    expect(
      buildBreadcrumbJsonLd([
        { name: "Baynun", url: "https://baynun.example/en" },
        { name: "Blog", url: "https://baynun.example/en/blog" },
        { name: "Post", url: "https://baynun.example/en/blog/post" },
      ]),
    ).toEqual({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "Baynun",
          item: "https://baynun.example/en",
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "Blog",
          item: "https://baynun.example/en/blog",
        },
        {
          "@type": "ListItem",
          position: 3,
          name: "Post",
          item: "https://baynun.example/en/blog/post",
        },
      ],
    });
  });
});

describe("article JSON-LD", () => {
  const article = buildArticleJsonLd({
    base: "https://baynun.example",
    url: "https://baynun.example/ar/blog/post",
    locale: "ar",
    name: "Baynun",
    headline: "Title",
    description: "Summary",
    image: "/images/post.png",
    publishedAt: new Date("2026-01-02T00:00:00.000Z"),
    modifiedAt: "2026-02-03T00:00:00.000Z",
  });

  it("points at the localized page and the shared organization", () => {
    expect(article).toMatchObject({
      "@context": "https://schema.org",
      "@type": "Article",
      headline: "Title",
      description: "Summary",
      inLanguage: "ar",
      image: "https://baynun.example/images/post.png",
      datePublished: "2026-01-02T00:00:00.000Z",
      dateModified: "2026-02-03T00:00:00.000Z",
      mainEntityOfPage: {
        "@type": "WebPage",
        "@id": "https://baynun.example/ar/blog/post",
      },
      publisher: {
        "@type": "Organization",
        "@id": "https://baynun.example/#organization",
        name: "Baynun",
        logo: {
          "@type": "ImageObject",
          url: "https://baynun.example/icon.svg",
        },
      },
    });
  });
});

describe("buildPricingJsonLd", () => {
  it("emits SAR offers per billing period, VAT excluded", () => {
    const data = buildPricingJsonLd({
      url: "https://example.com/en/pricing",
      name: "Baynun",
      description: "d",
      offers: [
        { name: "Free", price: 0, currency: "SAR", unitCode: "MON" },
        { name: "Starter", price: 149, currency: "SAR", unitCode: "MON" },
        { name: "Starter", price: 1490, currency: "SAR", unitCode: "ANN" },
      ],
    });
    expect(data.offers).toHaveLength(3);
    expect(data.offers[1]).toMatchObject({
      "@type": "Offer",
      price: "149.00",
      priceCurrency: "SAR",
      priceSpecification: { unitCode: "MON", valueAddedTaxIncluded: false },
    });
    expect(data.offers[2]).toMatchObject({
      price: "1490.00",
      priceSpecification: { unitCode: "ANN", valueAddedTaxIncluded: false },
    });
  });
});
