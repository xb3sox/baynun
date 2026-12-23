import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { watchPageHealth } from "../helpers/page-health";

// Search and share metadata of the public pages. Deterministic: nothing here
// leaves the app under test.

const cases = [
  {
    locale: "ar",
    ogLocale: "ar_SA",
    alternateOgLocale: "en_US",
    title: "وكيل ذكي لخدمة العملاء بالعربية على موقعك | بَيْنُون",
    description:
      "أنشئ وكيلًا ذكيًا من رابط موقعك. يرد على عملائك بالعربية والإنجليزية من محتواك أنت، ويمكنه أن يبيّن مصادره، ويستطيع فريقك التدخل وتولّي المحادثة.",
  },
  {
    locale: "en",
    ogLocale: "en_US",
    alternateOgLocale: "ar_SA",
    title: "Arabic AI customer service agent for your website | Baynun",
    description:
      "Create an AI agent from your website link. It answers your customers in Arabic and English from your own content, can show its sources, and your team can step in and take over a conversation.",
  },
] as const;

/** The configured public origin (the app under test when none is set). */
const publicOrigin = (baseUrl: string | undefined) =>
  (
    process.env.NEXT_PUBLIC_URL ?? new URL(baseUrl ?? "http://localhost").origin
  ).replace(/\/+$/, "");

/** `href` is absolute, on the configured public origin, at `path`. */
const expectOn = (origin: string, href: string | null, path: string) =>
  expect(href).toBe(`${origin}${path}`);

for (const {
  locale,
  ogLocale,
  alternateOgLocale,
  title,
  description,
} of cases) {
  test(`/${locale} landing: localized title, description, canonical, hreflang and Open Graph`, async ({
    page,
    request,
  }) => {
    const health = watchPageHealth(page);
    await page.goto(localized(pathsConfig.index, locale));
    const origin = publicOrigin(page.url());

    await expect(page).toHaveTitle(title);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      description,
    );
    await expect(page.locator("html")).toHaveAttribute("lang", locale);

    // Self canonical, absolute.
    expectOn(
      origin,
      await page.locator('link[rel="canonical"]').getAttribute("href"),
      `/${locale}`,
    );

    // hreflang: both languages and x-default (the Arabic landing).
    const alternate = (hreflang: string) =>
      page.locator(`link[rel="alternate"][hreflang="${hreflang}"]`);
    await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(
      3,
    );
    expectOn(origin, await alternate("ar").getAttribute("href"), "/ar");
    expectOn(origin, await alternate("en").getAttribute("href"), "/en");
    expectOn(origin, await alternate("x-default").getAttribute("href"), "/ar");

    // Open Graph and Twitter.
    await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute(
      "content",
      ogLocale,
    );
    await expect(
      page.locator('meta[property="og:locale:alternate"]'),
    ).toHaveAttribute("content", alternateOgLocale);
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
      "content",
      title.split(" | ")[0] ?? "",
    );
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
      "content",
      "summary_large_image",
    );

    // The share images exist and are images.
    for (const selector of [
      'meta[property="og:image"]',
      'meta[name="twitter:image"]',
    ]) {
      const url = await page.locator(selector).getAttribute("content");
      // On the configured public origin; fetched from the app under test.
      expect(url).toMatch(
        new RegExp(`^${origin}/${locale}/(opengraph|twitter)-image`),
      );
      const image = await request.get(new URL(url ?? "").pathname);
      expect(image.status()).toBe(200);
      expect(image.headers()["content-type"]).toMatch(/^image\/png/);
    }

    // Structured data: the visible FAQ is mirrored, nothing about prices.
    const jsonLd = await page
      .locator('script[type="application/ld+json"]')
      .textContent();
    expect(jsonLd).toContain('"FAQPage"');
    expect(jsonLd).not.toMatch(/"(offers|price|aggregateRating)/);

    await page.waitForLoadState("networkidle");
    expect(health.documentLoads()).toBe(1);
    expect(health.errors).toEqual([]);
  });

  test(`/${locale}/pricing is indexable with its own canonical`, async ({
    page,
  }) => {
    // Prices are published (`claims.pricesPublished`, #121).
    await page.goto(localized(pathsConfig.marketing.pricing, locale));
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    expectOn(
      publicOrigin(page.url()),
      await page.locator('link[rel="canonical"]').getAttribute("href"),
      `/${locale}/pricing`,
    );
  });

  test(`/${locale}/auth/login is noindex`, async ({ page }) => {
    await page.goto(localized(pathsConfig.auth.login, locale));
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
    );
  });

  test(`/${locale}/contact is indexable with its own canonical`, async ({
    page,
  }) => {
    await page.goto(localized(pathsConfig.marketing.contact, locale));
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    expectOn(
      publicOrigin(page.url()),
      await page.locator('link[rel="canonical"]').getAttribute("href"),
      `/${locale}/contact`,
    );
    await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(
      3,
    );
  });
}

test("sitemap.xml lists both landing URLs and the pricing page with alternates", async ({
  request,
}) => {
  const response = await request.get("/sitemap.xml");
  expect(response.status()).toBe(200);
  const xml = await response.text();

  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
    (match) => new URL(match[1] ?? "").pathname,
  );
  expect(locs).toEqual(expect.arrayContaining(["/ar", "/en"]));
  expect(locs).toEqual(expect.arrayContaining(["/ar/contact", "/en/contact"]));
  expect(locs).toEqual(expect.arrayContaining(["/ar/pricing", "/en/pricing"]));
  expect(
    locs.some((path) => /\/(auth|dashboard|admin|chat)\b/.test(path)),
  ).toBe(false);
  expect(xml).toContain('hreflang="x-default"');
  expect(xml).toContain('hreflang="ar"');
  expect(xml).toContain('hreflang="en"');
});

test("robots.txt points at the sitemap and keeps private areas out", async ({
  request,
}) => {
  const response = await request.get("/robots.txt");
  expect(response.status()).toBe(200);
  const text = await response.text();

  expect(text).toMatch(/^Sitemap: https?:\/\/\S+\/sitemap\.xml$/m);
  for (const path of ["/api", "/ar/dashboard", "/en/auth", "/ar/admin"]) {
    expect(text).toContain(`Disallow: ${path}`);
  }
});

for (const locale of ["ar", "en"] as const) {
  test(`missing blog post returns a localized 404 (${locale})`, async ({
    page,
  }) => {
    const response = await page.goto(
      localized("/blog/missing-e2e-post?tag=help", locale),
    );
    expect(response?.status()).toBe(404);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(
      page.getByRole("heading", {
        name: locale === "ar" ? "لم نجد هذه الصفحة" : "Page not found",
      }),
    ).toBeVisible();
  });
}
