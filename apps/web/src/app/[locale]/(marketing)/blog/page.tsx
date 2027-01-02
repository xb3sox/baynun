import { CollectionType, ContentTag } from "@workspace/cms";
import { cn } from "@workspace/ui";

import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";
import styles from "~/modules/marketing/blog/blog.module.css";
import { PostList } from "~/modules/marketing/blog/post-list";
import { getPosts } from "~/modules/marketing/blog/posts";
import { TagsPicker } from "~/modules/marketing/blog/tags-picker";
import { ArticleRows } from "~/modules/marketing/docs/article-list";
import { getArticles, isNotOpen } from "~/modules/marketing/docs/library";
import {
  PageBand,
  PageOpening,
  SitePage,
} from "~/modules/marketing/layout/page";
import pageStyles from "~/modules/marketing/layout/page.module.css";
import reading from "~/modules/marketing/layout/reading.module.css";
import site from "~/modules/marketing/layout/site.module.css";

/** An empty blog is a thin page: indexable only once it has posts. */
export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ locale: string }>;
}) => {
  const { locale } = await params;
  return getMetadata({
    title: "marketing:blog.label",
    description: "marketing:blog.description",
    canonical: pathsConfig.marketing.blog.index,
    availableIn: getContentLocales(CollectionType.BLOG),
    robots: getPosts(locale).length ? undefined : "noindex-follow",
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

  const { t } = await getTranslation({
    ns: ["marketing", "common"],
    locale,
  });
  const posts = getPosts(locale);
  const items = tag ? posts.filter((post) => post.tags.includes(tag)) : posts;
  const tags = Object.values(ContentTag).filter((topic) =>
    posts.some((post) => post.tags.includes(topic)),
  );

  return (
    <SitePage>
      <PageOpening
        title={t("blog.title")}
        line={
          items.length ? undefined : (
            <span role="status">{t("blog.empty")}</span>
          )
        }
      >
        {posts.length > 0 && <TagsPicker tags={tags} />}
        {posts.length > 0 && !items.length && (
          <div className={reading.acts}>
            <TurboLink
              data-button
              className={cn(site.btn, site.two)}
              href={pathsConfig.marketing.blog.index}
            >
              {t("blog.clear")}
            </TurboLink>
          </div>
        )}
      </PageOpening>

      {!posts.length && (
        <PageBand aria-labelledby="blog-guides" className={reading.group}>
          <h2 id="blog-guides" className={reading.side}>
            {t("blog.guides")}
          </h2>
          <div className={reading.main}>
            <ArticleRows
              articles={getArticles(locale)
                .filter(({ slug }) => !isNotOpen(slug))
                .slice(0, 3)}
            />
            <div className={cn(reading.acts, styles.all)}>
              <TurboLink
                href={pathsConfig.marketing.docs.index}
                className={pageStyles.link}
              >
                {t("common:docs.back")}
              </TurboLink>
            </div>
          </div>
        </PageBand>
      )}

      {items.length > 0 && (
        <PageBand className={styles.posts}>
          <PostList posts={items} tag={tag} locale={locale} />
        </PageBand>
      )}
    </SitePage>
  );
}
