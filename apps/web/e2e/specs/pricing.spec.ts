import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { CURRENCY_AMOUNT } from "../helpers/currency";
import { watchPageHealth } from "../helpers/page-health";

const cases = [
  {
    locale: "en",
    h1: "Simple pricing in riyals",
    plans: ["Free", "Starter", "Growth"],
    cta: "Talk to us",
    yearly: "Yearly (2 months free)",
  },
  {
    locale: "ar",
    h1: "أسعار واضحة بالريال",
    plans: ["مجانية", "المبتدئة", "النمو"],
    cta: "تواصل معنا",
    yearly: "سنوي (شهران مجانًا)",
  },
] as const;

for (const { locale, h1, plans, cta, yearly } of cases) {
  test(`/${locale}/pricing shows the SAR plans, noindex, with JSON-LD`, async ({
    page,
  }) => {
    const health = watchPageHealth(page);
    await page.goto(localized(pathsConfig.marketing.pricing, locale));

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(h1);
    // Unpublished until the margin check (IS_PRICING_PUBLISHED).
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
    );

    const main = page.getByRole("main");
    for (const name of plans) {
      await expect(main.getByRole("heading", { level: 2, name })).toBeVisible();
    }
    // Paid checkout is not open: paid plans point to the contact page,
    // plus the "Questions about a plan?" band below the comparison (#294).
    await expect(main.getByRole("link", { name: cta })).toHaveCount(3);

    const text = await page.locator("body").innerText();
    expect(text).toMatch(CURRENCY_AMOUNT);
    for (const name of ["Premium", "Enterprise", "Bestseller"]) {
      expect(text).not.toContain(name);
    }

    // Annual is derived: 10 x monthly, shown after the switch.
    const before = await main.innerText();
    await main.getByRole("button", { name: yearly }).click();
    await expect(main.getByRole("button", { name: yearly })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(await main.innerText()).not.toEqual(before);

    const jsonLd = await page
      .locator('script[type="application/ld+json"]')
      .allTextContents();
    expect(jsonLd.join("\n")).toContain('"priceCurrency":"SAR"');
    expect(jsonLd.join("\n")).toContain('"valueAddedTaxIncluded":false');

    await page.waitForLoadState("networkidle");
    expect(health.documentLoads()).toBe(1);
    expect(health.errors).toEqual([]);
  });
}

test("sitemap leaves the pricing page out until published", async ({
  request,
}) => {
  const res = await request.get("/sitemap.xml");
  expect(res.ok()).toBe(true);
  expect(await res.text()).not.toContain("/pricing");
});
