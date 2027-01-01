import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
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
  test(`/${locale}/pricing shows the SAR plans, indexable, with JSON-LD`, async ({
    page,
  }) => {
    const health = watchPageHealth(page);
    await page.goto(localized(pathsConfig.marketing.pricing, locale));

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(h1);
    // Prices are published (`claims.pricesPublished`, #121).
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);

    const main = page.getByRole("main");
    for (const name of plans) {
      await expect(main.getByRole("heading", { level: 2, name })).toBeVisible();
    }
    // Every plan says how many replies it has, in the same place.
    const replies = locale === "en" ? /AI repl\w+ a month/ : /ذكي\S* شهريًا/;
    const cards = main.locator("li").filter({
      has: page.getByRole("heading", { level: 2 }),
    });
    await expect(cards).toHaveCount(plans.length);
    for (const card of await cards.all()) {
      await expect(card.getByRole("listitem").nth(1)).toHaveText(replies);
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

test("sitemap lists the pricing page once prices are published", async ({
  request,
}) => {
  const res = await request.get("/sitemap.xml");
  expect(res.ok()).toBe(true);
  expect(await res.text()).toContain("/pricing");
});

test("pricing.json and llms.txt publish prices while online payment is closed", async ({
  request,
}) => {
  const manifest = (await (await request.get("/pricing.json")).json()) as {
    pricesPublished: boolean;
    onlinePayment: boolean;
    plans: { id: string; price: { monthly: number } | null }[];
  };
  expect(manifest.pricesPublished).toBe(true);
  expect(manifest.onlinePayment).toBe(false);
  expect(manifest.plans.every((plan) => plan.price !== null)).toBe(true);

  const llms = await (await request.get("/llms.txt")).text();
  expect(llms).toContain("Prices in SAR before 15% VAT");
  expect(llms).toContain("Online payment isn't open yet");
  expect(llms).not.toMatch(/pay online/i);
});

test("switching currency and language keeps the selected annual prices", async ({
  page,
  context,
}) => {
  const health = watchPageHealth(page);
  await installConsentBannerHandler(page);
  await page.goto(localized(pathsConfig.index, "ar"));
  const header = page.getByRole("banner");
  await header.getByRole("link", { name: "الأسعار" }).click();
  await expect(page).toHaveURL(/\/ar#pricing$/);
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "كل تفاصيل الأسعار" }).click();
  await expect(page).toHaveURL(/\/ar\/pricing$/);

  await main.getByRole("button", { name: /سنوي/ }).click();
  await expect(page).toHaveURL(/period=year/);
  await main.locator('a[href*="currency=usd"]').click();
  await expect(main.getByRole("button", { name: /سنوي/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page).toHaveURL(/currency=usd/);

  const language = header.getByRole("link", { name: "English" });
  await language.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/en\/pricing\?/);
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText(
    "Simple pricing in US dollars",
  );
  await expect(main.getByRole("button", { name: /Yearly/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    (await context.cookies()).find(({ name }) => name === "locale")?.value,
  ).toBe("en");
  await expect(page.locator('footer a[href^="/api/status"]')).toHaveCount(0);
  expect(health.errors).toEqual([]);
});
