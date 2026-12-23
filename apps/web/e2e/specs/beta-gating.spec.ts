import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { isCompetitorPagesOn } from "../helpers/beta-flags";
import { findCompetitorName } from "../helpers/competitor-names";
import { MATRIX_LOCALES, publicRoutes } from "../routes";

/**
 * Beta gating (#849): no competitor is named until counsel approves (#124).
 * Scans the rendered AR and EN marketing routes, JSON-LD and links included,
 * for the names in `docs/marketing/competitor-naming-review.md`.
 */
const competitorPages = [
  pathsConfig.marketing.compare("chatbase"),
  pathsConfig.marketing.alternatives("chatbase"),
] as const;

test.describe("competitor pages flag off (default)", () => {
  test.skip(isCompetitorPagesOn, "competitor-pages flag is on");

  for (const { locale } of MATRIX_LOCALES) {
    for (const route of publicRoutes) {
      // The home page a second time, for its form.
      if (route.lazySection === "load") continue;
      test(`/${locale}${route.path} names no competitor`, async ({ page }) => {
        const response = await page.goto(localized(route.path, locale));
        expect(response?.ok()).toBe(true);
        expect(findCompetitorName(await page.content())).toBeNull();
      });
    }

    // The competitor blog post is a draft (no page in any build); its gate
    // is unit-tested in `config/comparisons.test.ts`.
    for (const path of competitorPages) {
      test(`/${locale}${path} is a 404`, async ({ page }) => {
        const response = await page.goto(localized(path, locale));
        expect(response?.status()).toBe(404);
      });
    }
  }

  test("the sitemap lists no competitor page", async ({ request }) => {
    const sitemap = await (await request.get("/sitemap.xml")).text();
    expect(sitemap).not.toMatch(/\/(compare|alternatives)\//);
    expect(findCompetitorName(sitemap)).toBeNull();
  });
});

test.describe("competitor pages flag on", () => {
  test.skip(!isCompetitorPagesOn, "competitor-pages flag is off (default)");

  for (const { locale } of MATRIX_LOCALES) {
    for (const path of competitorPages) {
      test(`/${locale}${path} renders`, async ({ page }) => {
        const response = await page.goto(localized(path, locale));
        expect(response?.ok()).toBe(true);
        await expect(page.locator("h1")).toContainText("Chatbase");
      });
    }
  }

  test("the sitemap lists the competitor pages", async ({ request }) => {
    const sitemap = await (await request.get("/sitemap.xml")).text();
    for (const path of competitorPages) expect(sitemap).toContain(path);
  });
});
