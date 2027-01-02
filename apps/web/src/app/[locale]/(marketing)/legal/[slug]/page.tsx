import { notFound } from "next/navigation";

import {
  CollectionType,
  getContentItemBySlug,
  getContentItems,
} from "@workspace/cms";
import { formatDate } from "@workspace/i18n";
import { CURRENT_AGREEMENT } from "@workspace/shared/constants";
import { cn } from "@workspace/ui";

import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { Mdx } from "~/modules/common/mdx";
import {
  PageBand,
  PageOpening,
  SitePage,
} from "~/modules/marketing/layout/page";
import reading from "~/modules/marketing/layout/reading.module.css";

import type { SectionHeading } from "@workspace/cms";

interface PageParams {
  params: Promise<{
    slug: string;
    locale: string;
  }>;
}

/** Only published text is served: a draft answers 404 until it is approved. */
const getLegalItem = (slug: string, locale: string) =>
  getContentItemBySlug({
    collection: CollectionType.LEGAL,
    slug,
    locale,
  });

export default async function Page({ params }: PageParams) {
  const { slug, locale } = await params;
  const item = getLegalItem(slug, locale);

  if (!item) {
    return notFound();
  }

  const { t } = await getTranslation({ ns: "common", locale });
  const updatedAt = new Date(item.lastModifiedAt);
  // The agreement opens with the date of the version people accept.
  const isDatedInText = item.slug === CURRENT_AGREEMENT?.slug;

  return (
    <SitePage className={reading.reader}>
      <PageOpening title={item.title} line={item.description}>
        {!isDatedInText && (
          <p className={reading.meta}>
            {t("legal.updated")}{" "}
            <time dateTime={updatedAt.toISOString()}>
              {formatDate(updatedAt, locale)}
            </time>
          </p>
        )}
      </PageOpening>
      <PageBand className={reading.reading}>
        <TableOfContents title={t("legal.toc")} headings={item.headings} />
        <div
          lang={item.locale}
          dir={item.locale === "ar" ? "rtl" : "ltr"}
          className={reading.main}
        >
          <Mdx mdx={item.mdx} className={reading.prose} />
        </div>
      </PageBand>
    </SitePage>
  );
}

/** Beside the text on a wide screen; a closed list above it on phones. */
const TableOfContents = ({
  title,
  headings,
}: {
  title: string;
  headings: readonly SectionHeading[];
}) => {
  // The column stays, so the text keeps its place.
  if (!headings.length) return <div />;

  const links = (
    <ol className={reading.links}>
      {headings.map(({ id, title: label }) => (
        <li key={id}>
          <a href={`#${id}`}>{label}</a>
        </li>
      ))}
    </ol>
  );

  return (
    <nav aria-label={title} className={cn(reading.side, reading.stay)}>
      <details className={cn(reading.fold, reading.phone)}>
        <summary>{title}</summary>
        {links}
      </details>
      <div className={reading.wide}>
        <p className={reading.name}>{title}</p>
        {links}
      </div>
    </nav>
  );
};

export function generateStaticParams() {
  const slugs = getContentItems({
    collection: CollectionType.LEGAL,
  }).items.map(({ slug }) => slug);
  return [...new Set(slugs)].map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: PageParams) {
  const { slug, locale } = await params;
  const item = getLegalItem(slug, locale);

  if (!item) {
    return notFound();
  }

  return getMetadata({
    title: item.title,
    description: item.description,
    canonical: pathsConfig.marketing.legal(item.slug),
    availableIn: getContentLocales(CollectionType.LEGAL, item.slug),
  })({ params });
}
