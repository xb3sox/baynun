import { CollectionType } from "@workspace/cms";
import { getPathname } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";
import { ArticleRows } from "~/modules/marketing/docs/article-list";
import styles from "~/modules/marketing/docs/docs.module.css";
import { getArticles, groupArticles } from "~/modules/marketing/docs/library";
import { searchDocs } from "~/modules/marketing/docs/search";
import {
  PageBand,
  PageOpening,
  SitePage,
} from "~/modules/marketing/layout/page";
import pageStyles from "~/modules/marketing/layout/page.module.css";
import reading from "~/modules/marketing/layout/reading.module.css";
import site from "~/modules/marketing/layout/site.module.css";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ q?: string | string[] }>;
}

export default async function Page({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const query = readQuery((await searchParams).q);
  const { t } = await getTranslation({ ns: "common", locale });
  const articles = getArticles(locale);
  const results = searchDocs(articles, query);

  return (
    <SitePage>
      <PageOpening title={t("docs.title")} line={t("docs.line")}>
        <form
          role="search"
          // Prefixed: an unprefixed URL resolves through the shared locale
          // cookie and could land in another tab's language.
          action={getPathname({
            locale,
            path: pathsConfig.marketing.docs.index,
          })}
          data-slot="input-group"
          className={styles.search}
        >
          <label htmlFor="docs-search" className="sr-only">
            {t("docs.searchLabel")}
          </label>
          <input
            id="docs-search"
            data-slot="input-group-control"
            type="search"
            name="q"
            defaultValue={query}
            placeholder={t("docs.searchPlaceholder")}
          />
          <button type="submit" className={site.btn}>
            {t("docs.search")}
          </button>
        </form>
      </PageOpening>

      {query ? (
        <PageBand aria-labelledby="docs-results" className={reading.group}>
          <h2 id="docs-results" className={reading.side}>
            {t("docs.results", { query })}
          </h2>
          <div className={reading.main}>
            {results.length ? (
              <ArticleRows articles={results} />
            ) : (
              <p className={styles.empty}>{t("docs.noResults", { query })}</p>
            )}
            <div className={reading.acts}>
              {!results.length && (
                <TurboLink
                  data-button
                  className={cn(site.btn, site.two)}
                  href={pathsConfig.marketing.contact}
                >
                  {t("docs.support")}
                </TurboLink>
              )}
              <TurboLink
                href={pathsConfig.marketing.docs.index}
                className={pageStyles.link}
              >
                {t("docs.clear")}
              </TurboLink>
            </div>
          </div>
        </PageBand>
      ) : (
        groupArticles(articles).map((group) => (
          <PageBand
            key={group.category}
            aria-labelledby={`docs-${group.category}`}
            className={reading.group}
          >
            <h2 id={`docs-${group.category}`} className={reading.side}>
              {t(`docs.category.${group.category}`)}
            </h2>
            <div className={reading.main}>
              <ArticleRows articles={group.articles} />
            </div>
          </PageBand>
        ))
      )}
    </SitePage>
  );
}

const readQuery = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value)?.trim().slice(0, 100) ?? "";

export async function generateMetadata({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const query = readQuery((await searchParams).q);
  const { t } = await getTranslation({ ns: "common", locale });

  return getMetadata({
    title: t("helpGuides"),
    description: t("docs.description"),
    canonical: pathsConfig.marketing.docs.index,
    availableIn: getContentLocales(CollectionType.DOCS),
    // Search result pages are thin duplicates of the index.
    robots: query ? "noindex" : undefined,
  })({ params });
}
