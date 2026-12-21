import { notFound } from "next/navigation";

import {
  CollectionType,
  ContentStatus,
  getContentItemBySlug,
  getContentItems,
} from "@workspace/cms";
import { formatDate } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";

import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { Mdx } from "~/modules/common/mdx";
import {
  Section,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";

import type { SectionHeading } from "@workspace/cms";

interface PageParams {
  params: Promise<{
    slug: string;
    locale: string;
  }>;
}

/**
 * Published text wins; a draft (awaiting counsel) is still served, but with a
 * visible banner and `noindex`. Drafts stay out of the sitemap and hreflang.
 */
const getLegalItem = (slug: string, locale: string) =>
  getContentItemBySlug({
    collection: CollectionType.LEGAL,
    slug,
    locale,
  }) ??
  getContentItemBySlug({
    collection: CollectionType.LEGAL,
    slug,
    locale,
    status: ContentStatus.DRAFT,
  });

export default async function Page({ params }: PageParams) {
  const { slug, locale } = await params;
  const item = getLegalItem(slug, locale);

  if (!item) {
    return notFound();
  }

  const { t } = await getTranslation({ ns: "common", locale });
  const updatedAt = new Date(item.lastModifiedAt);

  return (
    <Section className="items-stretch">
      {/* Same width as the site header, not the full container. */}
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 sm:gap-12 md:gap-16 lg:gap-20">
        <SectionHeader className="mx-0 max-w-3xl items-start text-start">
          <SectionTitle as="h1" className="mt-0">
            {item.title}
          </SectionTitle>
          <SectionDescription className="text-pretty">
            {item.description}
          </SectionDescription>
          <p className="text-muted-foreground text-sm">
            {t("legal.updated")}{" "}
            <time dateTime={updatedAt.toISOString()}>
              {formatDate(updatedAt, locale)}
            </time>
          </p>
        </SectionHeader>
        <div
          className={cn(
            "grid w-full gap-8",
            item.headings.length > 0 &&
              "lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-16",
          )}
        >
          {item.headings.length > 0 && (
            <TableOfContents title={t("legal.toc")} headings={item.headings} />
          )}
          <div className="flex min-w-0 flex-col gap-8">
            {item.status === ContentStatus.DRAFT && (
              <Alert role="note" variant="primary" className="max-w-[65ch]">
                <AlertTitle>{t("legal.draft.title")}</AlertTitle>
                <AlertDescription>
                  {t("legal.draft.description")}
                </AlertDescription>
              </Alert>
            )}
            <div lang={item.locale} dir={item.locale === "ar" ? "rtl" : "ltr"}>
              <Mdx mdx={item.mdx} className="[&_h2]:scroll-mt-24" />
            </div>
          </div>
        </div>
      </div>
    </Section>
  );
}

/** Sticky on desktop; a collapsed list above the text on phones. */
const TableOfContents = ({
  title,
  headings,
}: {
  title: string;
  headings: readonly SectionHeading[];
}) => {
  const links = (
    <ol className="flex flex-col gap-1 text-sm">
      {headings.map(({ id, title: label }) => (
        <li key={id}>
          <a
            href={`#${id}`}
            className="text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:outline-ring block rounded-md px-2 py-1.5 transition-colors duration-(--duration-micro) focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {label}
          </a>
        </li>
      ))}
    </ol>
  );

  return (
    <nav aria-label={title} className="lg:sticky lg:top-24 lg:self-start">
      <details className="rounded-lg border p-2 lg:hidden">
        <summary className="min-h-11 cursor-pointer px-2 py-1.5 py-2 text-sm font-medium">
          {title}
        </summary>
        <div className="mt-2">{links}</div>
      </details>
      <div className="hidden lg:flex lg:flex-col lg:gap-3">
        <p className="px-2 text-sm font-medium">{title}</p>
        {links}
      </div>
    </nav>
  );
};

export function generateStaticParams() {
  const slugs = [ContentStatus.PUBLISHED, ContentStatus.DRAFT].flatMap(
    (status) =>
      getContentItems({ collection: CollectionType.LEGAL, status }).items.map(
        ({ slug }) => slug,
      ),
  );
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
    robots: item.status === ContentStatus.DRAFT ? "noindex" : undefined,
  })({ params });
}
