import { notFound } from "next/navigation";

import { config, isLocaleSupported } from "@workspace/i18n";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { seoOptions } from "~/lib/metadata";
import { buildRssFeed } from "~/lib/rss";
import { toAbsoluteUrl } from "~/lib/seo";
import { getChangelogEntries } from "~/modules/changelog/entries";

/** Entries ship with a deploy, so each language's feed is built once. */
export const dynamic = "force-static";

export const generateStaticParams = () =>
  config.locales.map((locale) => ({ locale }));

export const GET = async (
  _request: Request,
  { params }: { params: Promise<{ locale: string }> },
) => {
  const { locale } = await params;
  if (!isLocaleSupported(locale)) return notFound();

  const { t } = await getTranslation({ ns: "marketing", locale });
  const url = (path: string) => toAbsoluteUrl(seoOptions, locale, path);
  const { changelog } = pathsConfig.marketing;

  const xml = buildRssFeed({
    title: t("changelog.title"),
    description: t("changelog.description"),
    link: url(changelog.index),
    feedUrl: url(changelog.rss),
    language: locale,
    items: getChangelogEntries(locale).map((entry) => ({
      title: entry.title,
      description: entry.description,
      link: url(changelog.entry(entry.slug)),
      publishedAt: entry.publishedAt,
    })),
  });

  return new Response(xml, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
  });
};
