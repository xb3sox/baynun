import { describe, expect, it } from "vitest";

import { CollectionType, comparisons, content } from "@workspace/cms";

import { withoutApprovedHosting } from "./approved-hosting";
import { CLAIM_PATTERNS, claims } from "./claims";

import type { ClaimFlag } from "./claims";

/**
 * Launch blog posts (#126) read against the claims registry. A sentence that
 * names Baynun may state a claim only while its flag is on, and a post that
 * names a competitor cites the sourced comparison data (#123) and stays
 * neutral. Drafts are checked too: they are what gets reviewed and published.
 */
const LAUNCH_POSTS = [
  "chatbase-vs-baynun",
  "chatbot-lead-capture",
  "human-handoff-best-practices",
  "train-ai-agent-on-your-website",
  "whatsapp-24-hour-window",
  "whatsapp-business-api-saudi-arabia",
];

const LOCALES = ["ar", "en"] as const;

type Locale = (typeof LOCALES)[number];

const FAQ_HEADING: Partial<Record<string, string>> = {
  ar: "## الأسئلة الشائعة",
  en: "## Frequently asked questions",
};

/** "Baynun", or "بينون" / "بَيْنُون" with an attached و/ب/ل. */
const NAMES_PRODUCT = /\bBaynun\b|(?<!\p{L})[وبل]?(?:بينون|بَيْنُون)(?!\p{L})/u;

const NAMES_WHATSAPP = /WhatsApp|واتساب|\bAPI\b/i;

/** The landing's "not yet" wording for WhatsApp. */
const WHATSAPP_PENDING = /hasn't launched|لم (?:نطلق|يُ?طلق)/u;

/** Hosting or residency wording we cannot back (see faq-items.test.ts). */
const RESIDENCY = [
  /\b(hosted|stored|kept|located|resides?)\b[^.]*\bin\b/i,
  /(محفوظة|مخزّ?نة|مستضافة) (في|داخل)/,
  /مستضاف/,
  /متثل/,
];

/** Loaded wording that would rank a competitor rather than state a fact. */
const NOT_NEUTRAL =
  /\b(?:better|worse|cheaper|pricier|more expensive|overpriced|best|worst)\b|أفضل|أسوأ|أرخص|أغلى|باهظ/i;

const OFF_FLAGS = (Object.keys(claims) as ClaimFlag[]).filter(
  (flag) => !claims[flag],
);

const posts = content[CollectionType.BLOG];

const findPost = (slug: string, locale: Locale) =>
  posts.find((post) => post.slug === slug && post.locale === locale);

const sentences = (text: string) =>
  withoutApprovedHosting(text)
    .split(/[.!?؟\n]+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

const productSentences = (post: (typeof posts)[number]) =>
  sentences(`${post.title}\n${post.description}\n${post.content}`).filter(
    (sentence) => NAMES_PRODUCT.test(sentence),
  );

const formatDate = (locale: string, isoDate: string) =>
  new Intl.DateTimeFormat(locale, {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(isoDate));

const links = (text: string) =>
  [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(([, href]) => href ?? "");

describe("launch blog posts", () => {
  it("has every planned post in Arabic and English", () => {
    const missing = LAUNCH_POSTS.flatMap((slug) =>
      LOCALES.filter((locale) => !findPost(slug, locale)).map(
        (locale) => `${slug}/${locale}`,
      ),
    );
    expect(missing).toEqual([]);
  });

  describe.each(posts.map((post) => [`${post.slug}/${post.locale}`, post]))(
    "%s",
    (_, post) => {
      it("targets a keyword and has a meta description and an FAQ", () => {
        expect(post.keyword.trim()).not.toBe("");
        expect(post.description.trim()).not.toBe("");
        const heading = FAQ_HEADING[post.locale ?? ""] ?? "";
        expect(heading).not.toBe("");
        expect(post.content).toContain(heading);
        const faq = post.content.split(heading)[1] ?? "";
        expect(faq.match(/^### .+/gm)?.length ?? 0).toBeGreaterThanOrEqual(2);
      });

      it.each(OFF_FLAGS)("states no %s claim about Baynun", (flag) => {
        const offenders = productSentences(post).filter((sentence) =>
          CLAIM_PATTERNS[flag].test(sentence),
        );
        expect(offenders).toEqual([]);
      });

      it.runIf(!claims.whatsappLive)(
        "says WhatsApp hasn't launched wherever it ties it to Baynun",
        () => {
          const offenders = productSentences(post).filter(
            (sentence) =>
              NAMES_WHATSAPP.test(sentence) && !WHATSAPP_PENDING.test(sentence),
          );
          expect(offenders).toEqual([]);
        },
      );

      it.runIf(claims.whatsappLive)(
        "drops the 'not yet' WhatsApp line once WhatsApp is live",
        () => {
          expect(
            productSentences(post).filter((sentence) =>
              WHATSAPP_PENDING.test(sentence),
            ),
          ).toEqual([]);
        },
      );

      it("makes no hosting or residency claim about Baynun", () => {
        const offenders = productSentences(post).filter((sentence) =>
          RESIDENCY.some((pattern) => pattern.test(sentence)),
        );
        expect(offenders).toEqual([]);
      });
    },
  );
});

describe.each(comparisons)(
  "blog posts naming $competitor.name",
  (comparison) => {
    const host = new URL(comparison.competitor.url).hostname;
    const sources = comparison.rows.map(({ competitor }) => competitor.source);
    const naming = posts.filter((post) =>
      post.content.includes(comparison.competitor.name),
    );

    it("include the planned comparison post in both languages", () => {
      expect(
        naming
          .filter(({ slug }) => slug === `${comparison.slug}-vs-baynun`)
          .map(({ locale }) => locale ?? "")
          .sort((a, b) => a.localeCompare(b)),
      ).toEqual([...LOCALES]);
    });

    describe.each(naming.map((post) => [`${post.slug}/${post.locale}`, post]))(
      "%s",
      (_, post) => {
        const competitorLinks = links(post.content).filter(
          (href) => href.startsWith("http") && new URL(href).hostname === host,
        );

        it("links each competitor fact to a sourced comparison page", () => {
          expect(competitorLinks.length).toBeGreaterThan(0);
          const sourced = new Set(sources.map(({ url }) => url));
          expect(competitorLinks.filter((href) => !sourced.has(href))).toEqual(
            [],
          );
        });

        it("states the date the sources were read", () => {
          const cited = sources.filter(({ url }) =>
            competitorLinks.includes(url),
          );
          for (const { retrievedAt } of cited) {
            expect(post.content).toContain(
              formatDate(post.locale ?? "", retrievedAt),
            );
          }
        });

        it("links to the full comparison", () => {
          expect(links(post.content)).toContain(`/compare/${comparison.slug}`);
        });

        it("stays neutral", () => {
          expect(
            sentences(
              `${post.title}\n${post.description}\n${post.content}`,
            ).filter((sentence) => NOT_NEUTRAL.test(sentence)),
          ).toEqual([]);
        });
      },
    );
  },
);

/** Changelog entries (#587) follow the same honesty rules as blog posts. */
describe("changelog entries", () => {
  const entries = content[CollectionType.CHANGELOG];

  it("has at least the three beta entries, each in Arabic and English", () => {
    const slugs = [...new Set(entries.map(({ slug }) => slug))];
    expect(slugs.length).toBeGreaterThanOrEqual(3);
    for (const slug of slugs) {
      expect(
        entries
          .filter((entry) => entry.slug === slug)
          .map(({ locale }) => locale ?? "")
          .sort((a, b) => a.localeCompare(b)),
      ).toEqual([...LOCALES]);
    }
  });

  // Every sentence of an entry speaks about Baynun.
  describe.each(
    entries.map((entry) => [`${entry.slug}/${entry.locale}`, entry]),
  )("%s", (_, entry) => {
    const all = sentences(
      `${entry.title}\n${entry.description}\n${entry.content}`,
    );

    it.each(OFF_FLAGS)("states no %s claim", (flag) => {
      expect(all.filter((line) => CLAIM_PATTERNS[flag].test(line))).toEqual([]);
    });

    it.runIf(!claims.whatsappLive)(
      "says WhatsApp hasn't launched wherever it names it",
      () => {
        expect(
          all.filter(
            (line) => NAMES_WHATSAPP.test(line) && !WHATSAPP_PENDING.test(line),
          ),
        ).toEqual([]);
      },
    );

    it("makes no hosting or residency claim", () => {
      expect(
        all.filter((line) => RESIDENCY.some((pattern) => pattern.test(line))),
      ).toEqual([]);
    });
  });
});
