import { notFound } from "next/navigation";

import { CollectionType, getContentItemBySlug } from "@workspace/cms";

import { appConfig } from "~/config/app";
import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { isContentHidden } from "~/lib/flagged-content";
import { getTranslation } from "~/lib/i18n";
import {
  buildArticleJsonLd,
  buildBreadcrumbJsonLd,
  toJsonLdScript,
} from "~/lib/json-ld";
import { getMetadata, seoOptions } from "~/lib/metadata";
import { toAbsoluteUrl } from "~/lib/seo";
import { Post } from "~/modules/marketing/blog/post";
import { getCover } from "~/modules/marketing/blog/posts";
import { SitePage } from "~/modules/marketing/layout/page";
import reading from "~/modules/marketing/layout/reading.module.css";

export default async function Page({
  params,
  searchParams,
}: {
  searchParams: Promise<{ tag?: string }>;
  params: Promise<{ slug: string; locale: string }>;
}) {
  const { slug, locale } = await params;
  const item = getContentItemBySlug({
    collection: CollectionType.BLOG,
    slug,
    locale,
  });

  if (!item || isContentHidden(CollectionType.BLOG, item.slug)) {
    return notFound();
  }

  // The return link depends on the request, even when no posts were built.
  const { tag } = await searchParams;
  const { t } = await getTranslation({ ns: "marketing", locale });
  const base = appConfig.url.replace(/\/+$/, "");
  const url = (path: string) => toAbsoluteUrl(seoOptions, locale, path);
  const pageUrl = url(pathsConfig.marketing.blog.post(item.slug));
  const jsonLd = [
    buildArticleJsonLd({
      base,
      url: pageUrl,
      locale,
      name: appConfig.name,
      headline: item.title,
      description: item.description,
      image: item.thumbnail,
      publishedAt: item.publishedAt,
      modifiedAt: item.lastModifiedAt,
    }),
    buildBreadcrumbJsonLd([
      { name: appConfig.name, url: url(pathsConfig.index) },
      { name: t("blog.label"), url: url(pathsConfig.marketing.blog.index) },
      { name: item.title, url: pageUrl },
    ]),
  ];

  return (
    <SitePage className={reading.reader}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLdScript(jsonLd) }}
      />
      <Post post={item} tag={tag} locale={locale} />
    </SitePage>
  );
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string; locale: string }>;
}) {
  const { slug, locale } = await params;
  const item = getContentItemBySlug({
    collection: CollectionType.BLOG,
    slug,
    locale,
  });

  if (!item || isContentHidden(CollectionType.BLOG, item.slug)) {
    return notFound();
  }

  const cover = getCover(item);
  return getMetadata({
    title: item.title,
    description: item.description,
    type: "article",
    canonical: pathsConfig.marketing.blog.post(item.slug),
    availableIn: getContentLocales(CollectionType.BLOG, item.slug),
    images: cover
      ? [{ url: cover, width: 1200, height: 800, alt: item.title }]
      : undefined,
  })({ params });
}
