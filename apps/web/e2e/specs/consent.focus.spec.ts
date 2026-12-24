import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { walkBehindCard } from "../helpers/consent-card";

/**
 * The first-visit consent card never hides the focused control on a public
 * page (#1052, WCAG 2.4.11).
 */
const paths = [
  pathsConfig.index,
  pathsConfig.marketing.pricing,
  pathsConfig.marketing.contact,
];

for (const locale of ["ar", "en"] as const) {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1440, height: 900 },
  ]) {
    test(`${locale} ${viewport.width}px: the consent card hides no focused control`, async ({
      page,
      browserName,
    }) => {
      // WebKit skips links on Tab unless the OS setting is on.
      test.skip(browserName === "webkit", "Tab does not reach links in WebKit");
      test.setTimeout(120_000);
      await page.setViewportSize(viewport);
      for (const path of paths) {
        await page.goto(localized(path, locale));
        const { hidden, stops } = await walkBehindCard(page);
        expect(stops, `${path}: controls that took focus`).toBeGreaterThan(5);
        expect.soft(hidden, `${path}: focused behind the card`).toEqual([]);
      }
    });
  }
}
