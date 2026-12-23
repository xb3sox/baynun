import dayjs from "dayjs";
import duration from "dayjs/plugin/duration";
import Image from "next/image";

import { CollectionType, ContentStatus, getContentItems } from "@workspace/cms";
import { formatDate } from "@workspace/i18n";
import { SortOrder } from "@workspace/shared/constants";
import { Badge } from "@workspace/ui-web/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";

import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { isContentHidden } from "~/lib/flagged-content";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";
import { TagsPicker } from "~/modules/marketing/blog/tags-picker";
import {
  Section,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";

import type { ContentTag } from "@workspace/cms";

dayjs.extend(duration);

/** An empty blog is a thin page: indexable only once it has posts. */
export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ locale: string }>;
}) => {
  const { locale } = await params;
  const items = getContentItems({
    collection: CollectionType.BLOG,
    status: ContentStatus.PUBLISHED,
    locale,
  }).items.filter((item) => !isContentHidden(CollectionType.BLOG, item.slug));

  return getMetadata({
    title: "marketing:blog.label",
    description: "marketing:blog.description",
    canonical: pathsConfig.marketing.blog.index,
    availableIn: getContentLocales(CollectionType.BLOG),
    robots: items.length ? undefined : "noindex-follow",
  })({ params });
};

export default async function BlogPage({
  searchParams,
  params,
}: {
  searchParams: Promise<{ tag?: ContentTag }>;
  params: Promise<{ locale: string }>;
}) {
  const tag = (await searchParams).tag;
  const locale = (await params).locale;

  const { t } = await getTranslation({ ns: "marketing", locale });
  const items = getContentItems({
    collection: CollectionType.BLOG,
    tags: tag ? [tag] : [],
    sortBy: "publishedAt",
    sortOrder: SortOrder.DESCENDING,
    status: ContentStatus.PUBLISHED,
    locale,
  }).items.filter((item) => !isContentHidden(CollectionType.BLOG, item.slug));

  return (
    <Section>
      <SectionHeader>
        <SectionTitle as="h1" className="mt-0">
          {t("blog.title")}
        </SectionTitle>
        <SectionDescription>{t("blog.description")}</SectionDescription>
      </SectionHeader>

      {items.length > 0 || tag ? (
        <div className="-mt-2 sm:-mt-4 md:-mt-6 lg:-mt-10">
          <TagsPicker />
        </div>
      ) : null}

      {items.length === 0 ? (
        <div className="text-center">
          <p role="status" className="text-muted-foreground">
            {t("blog.empty")}
          </p>
          {!tag && (
            <TurboLink
              className="text-primary inline-flex min-h-11 items-center underline underline-offset-4"
              href={pathsConfig.marketing.docs.index}
            >
              {t("blog.guides")}
            </TurboLink>
          )}
          {tag && (
            <TurboLink
              href={pathsConfig.marketing.blog.index}
              className="text-primary inline-flex min-h-11 items-center underline"
            >
              {t("blog.clear")}
            </TurboLink>
          )}
        </div>
      ) : null}

      <div className="grid grid-cols-1 items-start justify-center gap-x-6 gap-y-8 md:grid-cols-2 md:gap-y-12 lg:grid-cols-3 lg:gap-y-16">
        {items.map((post) => (
          <TurboLink
            key={post.slug}
            href={
              pathsConfig.marketing.blog.post(post.slug) +
              (tag ? `?tag=${encodeURIComponent(tag)}` : "")
            }
            className="group h-full basis-136"
          >
            <Card className="group-hover:bg-muted/50 h-full border-none shadow-none">
              <CardHeader className="space-y-2 p-3 pb-2">
                <div className="bg-muted -mx-3 -mt-3 mb-3 aspect-12/8 overflow-hidden rounded-lg">
                  <div className="relative h-full w-full transition-transform duration-300 group-hover:scale-105">
                    <Image
                      alt=""
                      fill
                      src={post.thumbnail}
                      className="object-cover"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-1 pb-1">
                  {post.tags.map((tag) => (
                    <Badge key={tag} variant="outline">
                      {t(`blog.tag.${tag}`)}
                    </Badge>
                  ))}
                </div>
                <CardTitle className="font-heading text-lg leading-snug">
                  {post.title}
                </CardTitle>
                <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-sm">
                  <time dateTime={post.publishedAt.toISOString()}>
                    {formatDate(post.publishedAt, locale)}
                  </time>
                  <span aria-hidden>·</span>
                  <span>
                    {t("blog.timeToRead", {
                      time: Math.ceil(
                        dayjs.duration(post.timeToRead).asMinutes(),
                      ),
                    })}
                  </span>
                </div>
              </CardHeader>

              <CardContent className="p-3 pt-0">
                <p className="text-muted-foreground text-sm leading-relaxed">
                  {post.description}
                </p>
              </CardContent>
            </Card>
          </TurboLink>
        ))}
      </div>
    </Section>
  );
}
