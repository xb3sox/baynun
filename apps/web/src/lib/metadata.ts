import { config, getPathname, isKey } from "@workspace/i18n";
import { BRAND_COLORS } from "@workspace/shared/constants";

import { appConfig } from "~/config/app";
import { getTranslation } from "~/lib/i18n";
import { buildPageMetadata, getRobots } from "~/lib/seo";

import type { TranslationKey } from "@workspace/i18n";
import type { Metadata, Viewport } from "next";
import type { RobotsMode } from "~/lib/seo";

type OpenGraphType = "article" | "website";

interface SeoProps {
  readonly title?: TranslationKey | (string & Record<never, never>);
  /** The title names the brand itself: the template adds nothing. */
  readonly hasBrandInTitle?: boolean;
  readonly description?: TranslationKey | (string & Record<never, never>);
  /** App path (no locale). Indexable pages set it: canonical plus hreflang. */
  readonly canonical?: string;
  readonly type?: OpenGraphType;
  /** Overrides the generated Open Graph image (e.g. an article thumbnail). */
  readonly images?: {
    url: string;
    width: number;
    height: number;
    alt?: string;
  }[];
  /** Keeps the page out of search results. Such pages carry no canonical. */
  readonly robots?: RobotsMode;
  /** Languages this page exists in, when it is not all of them. */
  readonly availableIn?: readonly string[];
}

/** The same locale-aware URL options everything SEO-related uses. */
export const seoOptions = {
  baseUrl: appConfig.url,
  locales: config.locales,
  /** Arabic first: the Arabic URL is what `x-default` points at. */
  defaultLocale: appConfig.locale,
  getPathname,
} as const;

/** Layout-level `metadata` for areas that must never be indexed. */
export const noindexMetadata: Metadata = { robots: getRobots("noindex") };

const TITLE_SEPARATOR = " | ";

/**
 * Localized title, description, canonical, hreflang (all languages plus
 * `x-default`), Open Graph and Twitter fields. The Open Graph / Twitter image
 * comes from the `opengraph-image` / `twitter-image` routes unless `images`
 * is given.
 */
export const getMetadata =
  (
    {
      title,
      hasBrandInTitle = false,
      description = "marketing:product.description",
      canonical,
      type = "website",
      images,
      robots,
      availableIn,
    } = {} as SeoProps,
  ) =>
  async ({
    params,
  }: {
    params?: Promise<{ locale: string }>;
  }): Promise<Metadata> => {
    const locale = (await params)?.locale ?? appConfig.locale;
    const { t, i18n } = await getTranslation({ locale });
    const text = (value: string) =>
      isKey(value, i18n) ? (t(value) as string) : value;

    const metadata = buildPageMetadata(seoOptions, {
      locale,
      siteName: t("marketing:product.title"),
      title: title && text(title),
      description: text(description),
      canonical,
      type,
      images,
      robots,
      availableIn,
    });
    return hasBrandInTitle && title
      ? { ...metadata, title: { absolute: text(title) } }
      : metadata;
  };

/** Root metadata: the title template carries the localized brand name. */
export const generateDefaultMetadata = async ({
  params,
}: {
  params?: Promise<{ locale: string }>;
}): Promise<Metadata> => {
  const locale = (await params)?.locale ?? appConfig.locale;
  const { t } = await getTranslation({ locale });
  const siteName = t("marketing:product.title");

  return {
    ...(await getMetadata()({ params })),
    title: {
      template: `%s${TITLE_SEPARATOR}${siteName}`,
      default: siteName,
    },
    metadataBase: appConfig.url ? new URL(appConfig.url) : null,
  };
};

export const DEFAULT_VIEWPORT: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: BRAND_COLORS.paper },
    { media: "(prefers-color-scheme: dark)", color: BRAND_COLORS.ink },
  ],
};
