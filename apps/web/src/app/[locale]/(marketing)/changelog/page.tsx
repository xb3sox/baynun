import { CollectionType } from "@workspace/cms";
import { formatDate, getPathname } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { getChangelogEntries } from "~/modules/changelog/entries";
import { MarkChangelogRead } from "~/modules/changelog/mark-changelog-read";
import { Mdx } from "~/modules/common/mdx";
import {
  PageBand,
  PageOpening,
  SitePage,
} from "~/modules/marketing/layout/page";
import pageStyles from "~/modules/marketing/layout/page.module.css";
import reading from "~/modules/marketing/layout/reading.module.css";

import type { Metadata } from "next";

/** An empty changelog is a thin page: indexable only once it has entries. */
export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> => {
  const { locale } = await params;
  const metadata = await getMetadata({
    title: "marketing:changelog.label",
    description: "marketing:changelog.description",
    canonical: pathsConfig.marketing.changelog.index,
    availableIn: getContentLocales(CollectionType.CHANGELOG),
    robots: getChangelogEntries(locale).length ? undefined : "noindex-follow",
  })({ params });

  return {
    ...metadata,
    alternates: {
      ...metadata.alternates,
      types: {
        "application/rss+xml": getPathname({
          locale,
          path: pathsConfig.marketing.changelog.rss,
        }),
      },
    },
  };
};

export default async function ChangelogPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const { t } = await getTranslation({ ns: "marketing", locale });
  const entries = getChangelogEntries(locale);

  return (
    <SitePage>
      <PageOpening
        title={t("changelog.title")}
        line={t(entries.length ? "changelog.description" : "changelog.empty")}
      >
        <div className={reading.acts}>
          <a
            href={getPathname({
              locale,
              path: pathsConfig.marketing.changelog.rss,
            })}
            className={pageStyles.link}
          >
            {t("changelog.rss")}
          </a>
        </div>
      </PageOpening>

      <MarkChangelogRead
        latestAt={entries[0]?.publishedAt.toISOString() ?? null}
      />

      {entries.map((entry) => (
        <PageBand
          key={entry.slug}
          id={entry.slug}
          aria-labelledby={`${entry.slug}-title`}
          className={cn(reading.group, reading.entry)}
        >
          <time
            className={cn(reading.side, reading.stay)}
            dateTime={entry.publishedAt.toISOString()}
          >
            {formatDate(entry.publishedAt, locale, "UTC")}
          </time>
          <article className={reading.main}>
            <h2 id={`${entry.slug}-title`}>
              <a href={`#${entry.slug}`}>{entry.title}</a>
            </h2>
            <Mdx mdx={entry.mdx} className={reading.prose} />
          </article>
        </PageBand>
      ))}
    </SitePage>
  );
}
