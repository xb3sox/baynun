import { notFound } from "next/navigation";

import {
  CollectionType,
  getContentItemBySlug,
  getContentItems,
} from "@workspace/cms";

import { appConfig } from "~/config/app";
import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { isContentHidden } from "~/lib/flagged-content";
import { getTranslation } from "~/lib/i18n";
import { buildBreadcrumbJsonLd, toJsonLdScript } from "~/lib/json-ld";
import { getMetadata, seoOptions } from "~/lib/metadata";
import { toAbsoluteUrl } from "~/lib/seo";
import { Mdx } from "~/modules/common/mdx";
import { TurboLink } from "~/modules/common/turbo-link";
import {
  Section,
  SectionBadge,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";

interface PageParams {
  params: Promise<{
    slug: string;
    locale: string;
  }>;
}

export default async function Page({ params }: PageParams) {
  const { slug, locale } = await params;
  const item = getContentItemBySlug({
    collection: CollectionType.DOCS,
    slug,
    locale,
  });

  if (!item || isContentHidden(CollectionType.DOCS, item.slug)) {
    return notFound();
  }

  const { t } = await getTranslation({ ns: "common", locale });
  const url = (path: string) => toAbsoluteUrl(seoOptions, locale, path);
  const breadcrumb = buildBreadcrumbJsonLd([
    { name: appConfig.name, url: url(pathsConfig.index) },
    { name: t("docs.label"), url: url(pathsConfig.marketing.docs.index) },
    {
      name: item.title,
      url: url(pathsConfig.marketing.docs.article(item.slug)),
    },
  ]);

  return (
    <Section>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLdScript(breadcrumb) }}
      />
      <SectionHeader>
        <SectionBadge>{t(`docs.category.${item.category}`)}</SectionBadge>
        <SectionTitle as="h1">{item.title}</SectionTitle>
        <SectionDescription>{item.description}</SectionDescription>
      </SectionHeader>
      <div className="mx-auto w-full max-w-3xl min-w-0 [&_pre]:overflow-x-auto [&_pre]:text-start [&_pre]:[direction:ltr]">
        <Mdx mdx={item.mdx} />
      </div>
      {item.faq.length > 0 && (
        <section
          aria-labelledby="docs-faq"
          className="mx-auto flex w-full max-w-3xl flex-col gap-4"
        >
          <h2 id="docs-faq" className="text-xl font-semibold">
            {t("docs.faq")}
          </h2>
          <dl className="flex flex-col gap-4">
            {item.faq.map(({ q, a }) => (
              <div key={q} className="flex flex-col gap-1">
                <dt className="font-medium">{q}</dt>
                <dd className="text-muted-foreground">{a}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <div className="mx-auto flex w-full max-w-3xl flex-wrap justify-between gap-4">
        <TurboLink
          href={pathsConfig.marketing.docs.index}
          className="text-primary text-sm underline-offset-4 hover:underline"
        >
          {t("docs.back")}
        </TurboLink>
        <TurboLink
          href={pathsConfig.marketing.contact}
          className="text-primary text-sm underline underline-offset-4"
        >
          {t("docs.support")}
        </TurboLink>
      </div>
    </Section>
  );
}

export function generateStaticParams() {
  const slugs = getContentItems({ collection: CollectionType.DOCS })
    .items.map(({ slug }) => slug)
    .filter((slug) => !isContentHidden(CollectionType.DOCS, slug));
  return [...new Set(slugs)].map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: PageParams) {
  const { slug, locale } = await params;
  const item = getContentItemBySlug({
    collection: CollectionType.DOCS,
    slug,
    locale,
  });

  if (!item || isContentHidden(CollectionType.DOCS, item.slug)) {
    return notFound();
  }

  return getMetadata({
    title: item.title,
    description: item.description,
    canonical: pathsConfig.marketing.docs.article(item.slug),
    availableIn: getContentLocales(CollectionType.DOCS, item.slug),
  })({ params });
}
