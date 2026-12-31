import { afterEach, describe, expect, it, vi } from "vitest";

import { VAT_RATE_BASIS_POINTS } from "@workspace/billing";
import { CollectionType, comparisons, getContentItems } from "@workspace/cms";

import {
  COMPETITOR_NAMES,
  findCompetitorName,
} from "../../e2e/helpers/competitor-names";
import { isContentHidden } from "../lib/flagged-content";
import { getPricingPlans } from "../modules/billing/pricing/plans";
import { isComparisonsPublished } from "./comparisons";

// The pages import the app env; this test needs routes, not real config.
vi.hoisted(() => {
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.URL ??= "http://localhost:3000";
  process.env.NEXT_PUBLIC_URL ??= "http://localhost:3000";
});

vi.mock("next/root-params", () => ({ locale: () => Promise.resolve("en") }));

// Only a Next build knows its font loader.
vi.mock("~/modules/marketing/home/fonts", () => ({
  alanSans: { variable: "" },
  preloadHeadlineFont: () => undefined,
}));

const NOT_FOUND = "NEXT_NOT_FOUND";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error(NOT_FOUND);
  },
}));

const { default: sitemap } = await import("~/app/sitemap");
const comparePage =
  await import("~/app/[locale]/(marketing)/compare/[slug]/page");
const alternativesPage =
  await import("~/app/[locale]/(marketing)/alternatives/[slug]/page");

const FLAG = "NEXT_PUBLIC_FLAG_COMPETITOR_PAGES";
const pages = [
  ["compare", comparePage],
  ["alternatives", alternativesPage],
] as const;
const sitemapPaths = () => sitemap().map(({ url }) => new URL(url).pathname);

afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * Competitor pages stay hidden until competitor naming is approved (#124):
 * no static params, a 404 for page and metadata, and no sitemap entry.
 * The `competitor-pages` flag (#849) turns them on.
 */
describe("comparison pages with the flag off (default)", () => {
  it("are unpublished by default", () => {
    vi.stubEnv(FLAG, undefined);
    expect(isComparisonsPublished()).toBe(false);
  });

  for (const [name, page] of pages) {
    describe(`/${name}/[slug]`, () => {
      const params = Promise.resolve({ slug: "chatbase", locale: "en" });

      it("generates no static pages", () => {
        expect(page.generateStaticParams()).toEqual([]);
      });

      it("returns 404 for the page", async () => {
        await expect(page.default({ params })).rejects.toThrow(NOT_FOUND);
      });

      it("returns 404 for the metadata", async () => {
        await expect(page.generateMetadata({ params })).rejects.toThrow(
          NOT_FOUND,
        );
      });
    });
  }

  it("leaves them and competitor posts out of the sitemap", () => {
    for (const path of sitemapPaths()) {
      expect(path).not.toMatch(/\/(compare|alternatives)\//);
      expect(path).not.toMatch(/chatbase/);
    }
  });

  it("hides the competitor blog post", () => {
    expect(isContentHidden(CollectionType.BLOG, "chatbase-vs-baynun")).toBe(
      true,
    );
  });
});

describe("comparison pages with the flag on", () => {
  it("publishes pages, static params and sitemap entries", async () => {
    vi.stubEnv(FLAG, "true");
    expect(isComparisonsPublished()).toBe(true);
    for (const [name, page] of pages) {
      expect(page.generateStaticParams()).toContainEqual({ slug: "chatbase" });
      const params = Promise.resolve({ slug: "chatbase", locale: "en" });
      await expect(page.generateMetadata({ params })).resolves.toBeTruthy();
      expect(sitemapPaths()).toContain(`/en/${name}/chatbase`);
    }
    expect(isContentHidden(CollectionType.BLOG, "chatbase-vs-baynun")).toBe(
      false,
    );
  });
});

/** A post that names a competitor must follow the flag, draft or not. */
describe("blog posts that name a competitor", () => {
  it("reads the names from the naming review", () => {
    expect(COMPETITOR_NAMES).toContain("Chatbase");
  });

  it("are all gated by the flag", () => {
    vi.stubEnv(FLAG, undefined);
    const posts = ["published", "draft"].flatMap(
      (status) =>
        getContentItems({
          collection: CollectionType.BLOG,
          status: status as "published",
        }).items,
    );
    for (const post of posts) {
      const text = [post.title, post.description, post.content].join("\n");
      if (!findCompetitorName(text)) continue;
      // A post naming a competitor must be gated.
      expect({
        slug: post.slug,
        hidden: isContentHidden(CollectionType.BLOG, post.slug),
      }).toEqual({ slug: post.slug, hidden: true });
    }
  });
});

/** The comparison is plain text, so a price change has to reach it too. */
describe("Baynun's own prices in the comparison", () => {
  const paid = getPricingPlans().filter(({ monthly }) => monthly > 0);

  it.each(["ar", "en"] as const)("are those of the plans (%s)", (locale) => {
    for (const { rows, faq } of comparisons) {
      const texts = [
        rows.find(({ id }) => id === "pricing")?.baynun[locale],
        faq.find(({ id }) => id === "price")?.answer[locale],
      ];
      for (const text of texts) {
        for (const { monthly } of paid) {
          expect(text).toContain(String(monthly / 100));
        }
        expect(text).toContain(`${VAT_RATE_BASIS_POINTS / 100}%`);
      }
    }
  });
});
