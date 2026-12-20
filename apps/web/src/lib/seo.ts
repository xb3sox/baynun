import type { Metadata, MetadataRoute } from "next";

/**
 * Pure SEO building blocks (no env, no I/O) so they are unit-testable.
 * `lib/metadata.ts` wires them to the app config and translations.
 */

/** hreflang value for the URL served to visitors whose language we do not offer. */
export const X_DEFAULT = "x-default";

/** Open Graph locale per supported language. */
const OG_LOCALES: Record<string, string> = {
  ar: "ar_SA",
  en: "en_US",
};

export const getOgLocale = (locale: string) => OG_LOCALES[locale] ?? "en_US";

/** Other languages the page exists in (`og:locale:alternate`). */
export const getAlternateOgLocales = (
  locale: string,
  locales: readonly string[],
) => locales.filter((l) => l !== locale).map(getOgLocale);

/** Share image size (the `opengraph-image` / `twitter-image` routes). */
export const OG_IMAGE_SIZE = { width: 1200, height: 630 } as const;

/**
 * The per-language share images (`app/[locale]/opengraph-image` and
 * `twitter-image`). Linked explicitly: Next does not auto-link file-based
 * images under the `[locale]` root-params segment (checked on 16.4.6).
 */
export const getShareImages = (
  options: Pick<UrlOptions, "baseUrl">,
  locale: string,
  alt: string,
) => {
  const base = options.baseUrl.replace(/\/+$/, "");
  const image = (name: string) => [
    { url: `${base}/${locale}/${name}`, ...OG_IMAGE_SIZE, alt },
  ];

  return {
    openGraph: image("opengraph-image"),
    twitter: image("twitter-image"),
  };
};

/**
 * `noindex` drops the page and its links; `noindex-follow` drops only the
 * page (e.g. the pricing note, which still links to indexable pages).
 */
export type RobotsMode = "noindex" | "noindex-follow";

const ROBOTS: Record<RobotsMode, NonNullable<Metadata["robots"]>> = {
  noindex: { index: false, follow: false },
  "noindex-follow": { index: false, follow: true },
};

export const getRobots = (mode: RobotsMode) => ROBOTS[mode];

interface UrlOptions {
  /** Public origin, e.g. `https://baynun.example` (trailing slash tolerated). */
  readonly baseUrl: string;
  readonly locales: readonly string[];
  /** Served at `x-default`: Baynun is Arabic first, so the Arabic URL. */
  readonly defaultLocale: string;
  /** Maps a locale and an app path to the locale-prefixed pathname. */
  readonly getPathname: (args: { locale: string; path: string }) => string;
}

export const toAbsoluteUrl = (
  { baseUrl, getPathname }: Pick<UrlOptions, "baseUrl" | "getPathname">,
  locale: string,
  path: string,
) => `${baseUrl.replace(/\/+$/, "")}${getPathname({ locale, path })}`;

/**
 * Self canonical plus one hreflang per language and `x-default`, all absolute.
 * `availableIn` limits the alternates to languages the page really exists in.
 */
export const buildAlternates = (
  options: UrlOptions,
  {
    locale,
    path,
    availableIn = options.locales,
  }: { locale: string; path: string; availableIn?: readonly string[] },
) => {
  const url = (l: string) => toAbsoluteUrl(options, l, path);
  const languages: Record<string, string> = Object.fromEntries(
    options.locales
      .filter((l) => availableIn.includes(l))
      .map((l) => [l, url(l)]),
  );
  const fallback = availableIn.includes(options.defaultLocale)
    ? options.defaultLocale
    : availableIn[0];

  if (fallback) {
    languages[X_DEFAULT] = url(fallback);
  }

  return { canonical: url(locale), languages };
};

interface PageMetadataInput {
  readonly locale: string;
  readonly siteName: string;
  readonly title?: string;
  readonly description: string;
  /** App path (without the locale). Omit for pages that carry no canonical. */
  readonly canonical?: string;
  readonly type?: "website" | "article";
  readonly images?: {
    url: string;
    width: number;
    height: number;
    alt?: string;
  }[];
  readonly robots?: RobotsMode;
  readonly availableIn?: readonly string[];
}

/**
 * Title, description, canonical, hreflang, Open Graph and Twitter fields for
 * one page in one language. Indexable pages get a canonical and hreflang;
 * noindex pages get neither (a canonical on a noindex page sends mixed
 * signals).
 */
export const buildPageMetadata = (
  options: UrlOptions,
  {
    locale,
    siteName,
    title,
    description,
    canonical,
    type = "website",
    images,
    robots,
    availableIn,
  }: PageMetadataInput,
): Metadata => {
  const alternates =
    canonical && !robots
      ? buildAlternates(options, { locale, path: canonical, availableIn })
      : undefined;
  const common = { ...(title && { title }), description };
  const share = getShareImages(options, locale, siteName);

  return {
    ...common,
    ...(robots && { robots: getRobots(robots) }),
    ...(alternates && { alternates }),
    openGraph: {
      ...common,
      url: alternates?.canonical ?? options.baseUrl.replace(/\/+$/, ""),
      siteName,
      type,
      locale: getOgLocale(locale),
      alternateLocale: getAlternateOgLocales(
        locale,
        availableIn ?? options.locales,
      ),
      images: images ?? share.openGraph,
    },
    twitter: {
      card: "summary_large_image",
      ...common,
      images: images ?? share.twitter,
    },
  };
};

export interface SitemapRoute {
  /** App path without the locale. */
  readonly path: string;
  /** Languages the page exists in. */
  readonly locales: readonly string[];
  readonly lastModified?: Date;
  readonly changeFrequency?: MetadataRoute.Sitemap[number]["changeFrequency"];
  readonly priority?: number;
}

/** One entry per language and URL, each listing every alternate. */
export const buildSitemap = (
  options: UrlOptions,
  routes: readonly SitemapRoute[],
): MetadataRoute.Sitemap =>
  routes.flatMap(({ path, locales, ...rest }) => {
    const { languages } = buildAlternates(options, {
      locale: locales[0] ?? options.defaultLocale,
      path,
      availableIn: locales,
    });

    return locales.map((locale) => ({
      url: toAbsoluteUrl(options, locale, path),
      ...rest,
      alternates: { languages },
    }));
  });

/** Private areas crawlers have no business in, per language prefix. */
export const buildRobots = (
  { baseUrl, locales }: Pick<UrlOptions, "baseUrl" | "locales">,
  privatePaths: readonly string[],
): MetadataRoute.Robots => ({
  rules: {
    userAgent: "*",
    allow: "/",
    disallow: [
      "/api",
      ...privatePaths.flatMap((path) => [
        path,
        ...locales.map((locale) => `/${locale}${path}`),
      ]),
    ],
  },
  sitemap: `${baseUrl.replace(/\/+$/, "")}/sitemap.xml`,
});
