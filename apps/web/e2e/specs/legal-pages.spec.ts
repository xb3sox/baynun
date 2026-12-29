import { expect, test } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";

/** Only published legal pages are served and linked (#910). */

const contentDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/cms/src/collections/legal/content",
);
const slugs = readdirSync(contentDir);
const isPublished = (slug: string) =>
  /^status: published\r?$/m.test(
    readFileSync(path.join(contentDir, slug, "en.mdx"), "utf8"),
  );
const hidden = slugs.filter((slug) => !isPublished(slug));

const pages = [
  pathsConfig.index,
  pathsConfig.marketing.security,
  pathsConfig.marketing.pricing,
  pathsConfig.auth.register,
  pathsConfig.marketing.docs.index,
  pathsConfig.marketing.docs.article("privacy-and-data"),
  pathsConfig.marketing.docs.article("customer-data"),
  pathsConfig.marketing.legal("beta-agreement"),
];

for (const locale of ["ar", "en"]) {
  test(`serves published legal pages only (${locale})`, async ({ page }) => {
    for (const slug of slugs) {
      const response = await page.goto(
        localized(pathsConfig.marketing.legal(slug), locale),
      );
      expect(response?.status(), slug).toBe(isPublished(slug) ? 200 : 404);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
    }
  });

  test(`links no hidden legal page (${locale})`, async ({ page }) => {
    for (const pathname of pages) {
      const response = await page.goto(localized(pathname, locale));
      expect(response?.status(), pathname).toBe(200);
      const links = await page
        .locator("a[href]")
        .evaluateAll((anchors) =>
          anchors.map((anchor) => anchor.getAttribute("href") ?? ""),
        );
      expect(
        links.filter((href) =>
          hidden.some((slug) => href.includes(`/legal/${slug}`)),
        ),
        pathname,
      ).toEqual([]);
    }
  });
}
