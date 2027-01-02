import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import reading from "~/modules/marketing/layout/reading.module.css";

import styles from "./docs.module.css";
import { groupArticles, isNotOpen } from "./library";

import type { DocsArticle } from "./library";

/** Articles as rows: the whole row opens the article. */
export const ArticleRows = async ({
  articles,
}: {
  readonly articles: readonly DocsArticle[];
}) => {
  const { t } = await getTranslation({ ns: "common" });

  return (
    <ul className={reading.rows}>
      {articles.map((article) => (
        <li key={article.slug}>
          <TurboLink
            href={pathsConfig.marketing.docs.article(article.slug)}
            className={reading.row}
          >
            <span>
              <b>
                {article.title}
                {isNotOpen(article.slug) && (
                  <>
                    {" "}
                    <span className={styles.notOpen}>{t("docs.notOpen")}</span>
                  </>
                )}
              </b>
              <span>{article.description}</span>
            </span>
            <Icons.ArrowRight aria-hidden className="size-4 rtl:-scale-x-100" />
          </TurboLink>
        </li>
      ))}
    </ul>
  );
};

/** Every article: beside the one being read, a closed list above it on phones. */
export const ArticleNav = async ({
  articles,
  current,
}: {
  readonly articles: readonly DocsArticle[];
  readonly current: string;
}) => {
  const { t } = await getTranslation({ ns: "common" });
  const list = (
    <ul>
      {groupArticles(articles).map((group) => (
        <li key={group.category}>
          <p className={reading.name}>{t(`docs.category.${group.category}`)}</p>
          <ul className={reading.links}>
            {group.articles.map(({ slug, title }) => (
              <li key={slug}>
                <TurboLink
                  href={pathsConfig.marketing.docs.article(slug)}
                  aria-current={slug === current ? "page" : undefined}
                >
                  {title}
                  {isNotOpen(slug) && <span> · {t("docs.notOpen")}</span>}
                </TurboLink>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );

  return (
    <nav aria-label={t("helpGuides")} className={cn(reading.side, styles.side)}>
      <details className={cn(reading.fold, reading.phone)}>
        <summary>{t("docs.back")}</summary>
        {list}
      </details>
      <div className={reading.wide}>{list}</div>
    </nav>
  );
};
