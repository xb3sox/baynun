import { CollectionType } from "@workspace/cms";
import { formatDate, getPathname } from "@workspace/i18n";

import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { getChangelogEntries } from "~/modules/changelog/entries";
import { MarkChangelogRead } from "~/modules/changelog/mark-changelog-read";
import { Mdx } from "~/modules/common/mdx";
import {
  Section,
  SectionBadge,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";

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
    <Section>
      <SectionHeader className="flex flex-col items-center justify-center gap-3">
        <SectionBadge>{t("changelog.label")}</SectionBadge>
        <SectionTitle as="h1">{t("changelog.title")}</SectionTitle>
        <SectionDescription>{t("changelog.description")}</SectionDescription>
        <a
          href={getPathname({
            locale,
            path: pathsConfig.marketing.changelog.rss,
          })}
          className="text-primary text-sm underline-offset-4 hover:underline"
        >
          {t("changelog.rss")}
        </a>
      </SectionHeader>

      <MarkChangelogRead
        latestAt={entries[0]?.publishedAt.toISOString() ?? null}
      />

      {entries.length === 0 ? (
        <p className="text-muted-foreground text-center">
          {t("changelog.empty")}
        </p>
      ) : (
        <ol className="mx-auto flex w-full max-w-3xl flex-col gap-12">
          {entries.map((entry) => (
            <li
              key={entry.slug}
              id={entry.slug}
              className="target:border-primary scroll-mt-24 border-s-2 ps-5"
            >
              <article className="flex flex-col gap-2">
                <time
                  className="text-muted-foreground text-sm"
                  dateTime={entry.publishedAt.toISOString()}
                >
                  {formatDate(entry.publishedAt, locale, "UTC")}
                </time>
                <h2 className="text-2xl font-semibold tracking-tight">
                  <a
                    href={`#${entry.slug}`}
                    className="underline-offset-4 hover:underline"
                  >
                    {entry.title}
                  </a>
                </h2>
                <Mdx mdx={entry.mdx} className="pb-0" />
              </article>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}
