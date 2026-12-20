import { describe, expect, it } from "vitest";

import {
  buildAlternates,
  buildPageMetadata,
  buildRobots,
  buildSitemap,
  getOgLocale,
  getRobots,
  X_DEFAULT,
} from "./seo";

// Same shape as the i18n package getPathname: every locale is prefixed.
const options = {
  baseUrl: "https://baynun.example/",
  locales: ["ar", "en"],
  defaultLocale: "ar",
  getPathname: ({ locale, path }: { locale: string; path: string }) =>
    `/${locale}${path === "/" ? "" : path}`,
} as const;

const page = (locale: string, extra = {}) =>
  buildPageMetadata(options, {
    locale,
    siteName: "Baynun",
    title: "Title",
    description: "Description",
    canonical: "/contact",
    ...extra,
  });

describe("buildAlternates", () => {
  it("returns an absolute self canonical and every language plus x-default", () => {
    expect(
      buildAlternates(options, { locale: "en", path: "/contact" }),
    ).toEqual({
      canonical: "https://baynun.example/en/contact",
      languages: {
        ar: "https://baynun.example/ar/contact",
        en: "https://baynun.example/en/contact",
        [X_DEFAULT]: "https://baynun.example/ar/contact",
      },
    });
  });

  it("points x-default at the landing of the default (Arabic) language", () => {
    const { languages } = buildAlternates(options, { locale: "en", path: "/" });
    expect(languages[X_DEFAULT]).toBe("https://baynun.example/ar");
    expect(languages.en).toBe("https://baynun.example/en");
  });

  it("only lists the languages a page exists in", () => {
    const { languages } = buildAlternates(options, {
      locale: "en",
      path: "/blog/post",
      availableIn: ["en"],
    });
    expect(languages).toEqual({
      en: "https://baynun.example/en/blog/post",
      [X_DEFAULT]: "https://baynun.example/en/blog/post",
    });
  });
});

describe("buildPageMetadata", () => {
  it.each([
    ["ar", "ar_SA", ["en_US"]],
    ["en", "en_US", ["ar_SA"]],
  ])("sets Open Graph locale for %s", (locale, ogLocale, alternate) => {
    const meta = page(locale);
    expect(meta.openGraph).toMatchObject({
      locale: ogLocale,
      alternateLocale: alternate,
      siteName: "Baynun",
      url: `https://baynun.example/${locale}/contact`,
    });
    expect(getOgLocale(locale)).toBe(ogLocale);
  });

  it("uses absolute self canonical and hreflang for both languages", () => {
    const meta = page("ar");
    expect(meta.alternates?.canonical).toBe(
      "https://baynun.example/ar/contact",
    );
    expect(meta.alternates?.languages).toMatchObject({
      ar: "https://baynun.example/ar/contact",
      en: "https://baynun.example/en/contact",
      [X_DEFAULT]: "https://baynun.example/ar/contact",
    });
  });

  it("links the per-language share images with absolute URLs", () => {
    const meta = page("ar");
    expect(meta.openGraph?.images).toEqual([
      expect.objectContaining({
        url: "https://baynun.example/ar/opengraph-image",
        width: 1200,
        height: 630,
      }),
    ]);
    expect(meta.twitter?.images).toEqual([
      expect.objectContaining({
        url: "https://baynun.example/ar/twitter-image",
      }),
    ]);
    expect(meta.twitter).toMatchObject({ card: "summary_large_image" });
  });

  it("lets a page bring its own image", () => {
    const image = { url: "https://cdn.example/a.png", width: 1, height: 1 };
    expect(page("en", { images: [image] }).openGraph?.images).toEqual([image]);
  });

  it.each([
    ["noindex", { index: false, follow: false }],
    ["noindex-follow", { index: false, follow: true }],
  ] as const)(
    "%s pages carry robots and no canonical or hreflang",
    (mode, robots) => {
      const meta = page("en", { robots: mode });
      expect(meta.robots).toEqual(robots);
      expect(getRobots(mode)).toEqual(robots);
      expect(meta.alternates).toBeUndefined();
    },
  );

  it("advertises only the languages a page exists in (single-language content)", () => {
    const meta = page("en", { canonical: "/blog/post", availableIn: ["en"] });
    expect(meta.alternates?.languages).toEqual({
      en: "https://baynun.example/en/blog/post",
      [X_DEFAULT]: "https://baynun.example/en/blog/post",
    });
    expect(meta.openGraph).toMatchObject({ alternateLocale: [] });
  });

  it("leaves robots unset on indexable pages", () => {
    expect(page("en").robots).toBeUndefined();
  });

  it("omits the title when none is given (the layout default applies)", () => {
    const meta = buildPageMetadata(options, {
      locale: "ar",
      siteName: "Baynun",
      description: "d",
    });
    expect(meta).not.toHaveProperty("title");
    expect(meta.openGraph?.url).toBe("https://baynun.example");
  });
});

describe("buildSitemap", () => {
  const routes = [
    { path: "/", locales: ["ar", "en"] },
    { path: "/contact", locales: ["ar", "en"] },
    { path: "/blog/only-en", locales: ["en"], lastModified: new Date(0) },
  ];
  const sitemap = buildSitemap(options, routes);

  it("lists each page once per language, absolute", () => {
    expect(sitemap.map((entry) => entry.url)).toEqual([
      "https://baynun.example/ar",
      "https://baynun.example/en",
      "https://baynun.example/ar/contact",
      "https://baynun.example/en/contact",
      "https://baynun.example/en/blog/only-en",
    ]);
  });

  it("gives every entry all its alternates, with x-default", () => {
    expect(sitemap[1]?.alternates?.languages).toEqual({
      ar: "https://baynun.example/ar",
      en: "https://baynun.example/en",
      [X_DEFAULT]: "https://baynun.example/ar",
    });
    expect(sitemap[4]?.alternates?.languages).toEqual({
      en: "https://baynun.example/en/blog/only-en",
      [X_DEFAULT]: "https://baynun.example/en/blog/only-en",
    });
    expect(sitemap[4]?.lastModified).toEqual(new Date(0));
  });

  it("does not contain pages that were not passed in (pricing note)", () => {
    expect(sitemap.some((entry) => entry.url.includes("/pricing"))).toBe(false);
  });
});

describe("buildRobots", () => {
  const robots = buildRobots(options, ["/dashboard", "/auth"]);

  it("disallows the API and the private areas with and without a language prefix", () => {
    expect(robots.rules).toMatchObject({
      userAgent: "*",
      allow: "/",
      disallow: [
        "/api",
        "/dashboard",
        "/ar/dashboard",
        "/en/dashboard",
        "/auth",
        "/ar/auth",
        "/en/auth",
      ],
    });
  });

  it("points at the sitemap on the public URL", () => {
    expect(robots.sitemap).toBe("https://baynun.example/sitemap.xml");
  });
});
