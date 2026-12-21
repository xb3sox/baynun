import dayjs from "dayjs";
import duration from "dayjs/plugin/duration";
import Image from "next/image";
import { notFound } from "next/navigation";

import {
  CollectionType,
  getContentItemBySlug,
  getContentItems,
} from "@workspace/cms";
import { formatDate } from "@workspace/i18n";
import { badgeVariants } from "@workspace/ui-web/badge";

import { appConfig } from "~/config/app";
import { BLOG_PREFIX, pathsConfig } from "~/config/paths";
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
import { Mdx } from "~/modules/common/mdx";
import { TurboLink } from "~/modules/common/turbo-link";
import {
  Section,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";

dayjs.extend(duration);

export default async function Page({
  params,
  searchParams,
}: {
  searchParams: Promise<{ tag?: string }>;
  params: Promise<{ slug: string; locale: string }>;
}) {
  const { slug, locale } = await params;
  const { tag } = await searchParams;
  const item = getContentItemBySlug({
    collection: CollectionType.BLOG,
    slug,
    locale,
  });

  if (!item || isContentHidden(CollectionType.BLOG, item.slug)) {
    return notFound();
  }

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
    <Section>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLdScript(jsonLd) }}
      />
      <SectionHeader className="w-full max-w-[65ch] items-start text-start">
        <div className="flex flex-wrap gap-1 md:gap-1.5">
          {item.tags.map((tag) => (
            <TurboLink
              key={tag}
              href={`${BLOG_PREFIX}?tag=${tag}`}
              className={badgeVariants({ variant: "outline" })}
            >
              {t(`blog.tag.${tag}`)}
            </TurboLink>
          ))}
        </div>
        <SectionTitle as="h1" className="mt-2 text-3xl md:text-4xl">
          {item.title}
        </SectionTitle>
        <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-sm">
          <time dateTime={item.publishedAt.toISOString()}>
            {formatDate(item.publishedAt, locale)}
          </time>

          {item.timeToRead && <span aria-hidden>·</span>}
          {typeof item.timeToRead !== "undefined" && (
            <span>
              {t("blog.timeToRead", {
                time: Math.ceil(dayjs.duration(item.timeToRead).asMinutes()),
              })}
            </span>
          )}
        </div>

        <SectionDescription className="text-pretty">
          {item.description}
        </SectionDescription>

        <div className="relative mt-4 aspect-12/8 w-full">
          <Image
            alt=""
            fill
            src={item.thumbnail}
            className="rounded-lg object-cover"
          />
        </div>
      </SectionHeader>

      <Mdx mdx={item.mdx} />
      <TurboLink
        className="text-primary inline-flex min-h-11 items-center underline underline-offset-4"
        href={
          tag && item.tags.some((value) => value === tag)
            ? `${BLOG_PREFIX}?tag=${encodeURIComponent(tag)}`
            : BLOG_PREFIX
        }
      >
        {t("blog.back")}
      </TurboLink>
    </Section>
  );
}

export function generateStaticParams() {
  return getContentItems({ collection: CollectionType.BLOG })
    .items.filter((post) => !isContentHidden(CollectionType.BLOG, post.slug))
    .map((post) => ({
      slug: post.slug,
    }));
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

  return getMetadata({
    title: item.title,
    description: item.description,
    type: "article",
    canonical: pathsConfig.marketing.blog.post(item.slug),
    availableIn: getContentLocales(CollectionType.BLOG, item.slug),
    images: [
      {
        url: item.thumbnail,
        width: 1200,
        height: 800,
        alt: item.title,
      },
    ],
  })({ params });
}
