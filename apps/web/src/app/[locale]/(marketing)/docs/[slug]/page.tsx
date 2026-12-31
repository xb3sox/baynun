import { notFound } from "next/navigation";

import {
  CollectionType,
  getContentItemBySlug,
  getContentItems,
} from "@workspace/cms";
import { Icons } from "@workspace/ui-web/icons";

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
import { ArticleNav } from "~/modules/marketing/docs/article-list";
import styles from "~/modules/marketing/docs/docs.module.css";
import { getArticles, isNotOpen } from "~/modules/marketing/docs/library";
import {
  PageBand,
  PageOpening,
  SitePage,
} from "~/modules/marketing/layout/page";
import pageStyles from "~/modules/marketing/layout/page.module.css";
import reading from "~/modules/marketing/layout/reading.module.css";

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
    { name: t("helpGuides"), url: url(pathsConfig.marketing.docs.index) },
    {
      name: item.title,
      url: url(pathsConfig.marketing.docs.article(item.slug)),
    },
  ]);

  const articles = getArticles(locale);
  const at = articles.findIndex((article) => article.slug === slug);
  const next = articles
    .slice(at + 1)
    .find((article) => !isNotOpen(article.slug));

  return (
    <SitePage className={reading.reader}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLdScript(breadcrumb) }}
      />
      <PageOpening
        over={
          <p className={reading.over}>
            <TurboLink href={pathsConfig.marketing.docs.index}>
              {t("helpGuides")}
            </TurboLink>
            <span aria-hidden>/</span>
            <span>{t(`docs.category.${item.category}`)}</span>
          </p>
        }
        title={
          isNotOpen(slug) ? (
            <>
              {item.title}{" "}
              <span className={styles.notOpen}>{t("docs.notOpen")}</span>
            </>
          ) : (
            item.title
          )
        }
        line={item.description}
      />
      <PageBand className={reading.reading}>
        <ArticleNav articles={articles} current={slug} />
        <div className={reading.main}>
          <Mdx mdx={item.mdx} className={reading.prose} />
          {item.faq.length > 0 && (
            <section aria-labelledby="docs-faq" className={reading.after}>
              <h2 id="docs-faq">{t("docs.faq")}</h2>
              <dl className={reading.answers}>
                {item.faq.map(({ q, a }) => (
                  <div key={q}>
                    <dt>{q}</dt>
                    <dd>{a}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
          <div className={reading.after}>
            {next && (
              <div className={reading.rows}>
                <TurboLink
                  href={pathsConfig.marketing.docs.article(next.slug)}
                  className={reading.row}
                >
                  <span>
                    <span>{t("docs.next")}</span>
                    <b>{next.title}</b>
                  </span>
                  <Icons.ArrowRight
                    aria-hidden
                    className="size-4 rtl:-scale-x-100"
                  />
                </TurboLink>
              </div>
            )}
            <div className={reading.acts}>
              <TurboLink
                href={pathsConfig.marketing.docs.index}
                className={pageStyles.link}
              >
                {t("docs.back")}
              </TurboLink>
              <TurboLink
                href={pathsConfig.marketing.contact}
                className={pageStyles.link}
              >
                {t("docs.support")}
              </TurboLink>
            </div>
          </div>
        </div>
      </PageBand>
    </SitePage>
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
