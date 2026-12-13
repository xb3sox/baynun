import { describe, expect, it, vi } from "vitest";

import { IS_COMPARISONS_PUBLISHED } from "./comparisons";

// The pages import the app env; this test needs routes, not real config.
vi.hoisted(() => {
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.URL ??= "http://localhost:3000";
  process.env.NEXT_PUBLIC_URL ??= "http://localhost:3000";
});

vi.mock("next/root-params", () => ({ locale: () => Promise.resolve("en") }));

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

/**
 * Competitor pages stay hidden until competitor naming is approved (#124):
 * no static params, a 404 for page and metadata, and no sitemap entry.
 */
describe("comparison pages while unpublished", () => {
  it("are unpublished until #124 is approved", () => {
    expect(IS_COMPARISONS_PUBLISHED).toBe(false);
  });

  for (const [name, page] of [
    ["compare", comparePage],
    ["alternatives", alternativesPage],
  ] as const) {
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

  it("leaves them out of the sitemap", () => {
    const paths = sitemap().map(({ url }) => new URL(url).pathname);
    for (const path of paths) {
      expect(path).not.toMatch(/\/(compare|alternatives)\//);
    }
  });
});
