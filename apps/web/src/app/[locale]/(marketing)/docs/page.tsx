import { CollectionType, DocsCategory, getContentItems } from "@workspace/cms";
import { getPathname } from "@workspace/i18n";
import { SortOrder } from "@workspace/shared/constants";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Input } from "@workspace/ui-web/input";

import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { isContentHidden } from "~/lib/flagged-content";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";
import { searchDocs } from "~/modules/marketing/docs/search";
import {
  Section,
  SectionBadge,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";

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
    <Section>
      <SectionHeader>
        <SectionBadge>{t("docs.label")}</SectionBadge>
        <SectionTitle as="h1">{t("docs.title")}</SectionTitle>
        <SectionDescription>{t("docs.description")}</SectionDescription>
        <form
          role="search"
          // Prefixed: an unprefixed URL resolves through the shared locale
          // cookie and could land in another tab's language.
          action={getPathname({
            locale,
            path: pathsConfig.marketing.docs.index,
          })}
          className="mx-auto flex w-full max-w-xl gap-2"
        >
          <label htmlFor="docs-search" className="sr-only">
            {t("docs.searchLabel")}
          </label>
          <Input
            id="docs-search"
            type="search"
            name="q"
            defaultValue={query}
            placeholder={t("docs.searchPlaceholder")}
            className="flex-1"
          />
          <Button type="submit">{t("docs.search")}</Button>
        </form>
      </SectionHeader>

      <div className="mx-auto flex w-full max-w-3xl flex-col gap-10">
        {query ? (
          <section
            aria-labelledby="docs-results"
            className="flex flex-col gap-4"
          >
            <h2 id="docs-results" className="text-xl font-semibold">
              {t("docs.results", { query })}
            </h2>
            {results.length ? (
              <ArticleList articles={results} />
            ) : (
              <p className="text-muted-foreground">
                {t("docs.noResults", { query })}
              </p>
            )}
            <TurboLink
              href={pathsConfig.marketing.docs.index}
              className="text-primary text-sm underline-offset-4 hover:underline"
            >
              {t("docs.clear")}
            </TurboLink>
            {!results.length && (
              <TurboLink
                className="text-primary inline-flex min-h-11 items-center text-sm underline"
                href={pathsConfig.marketing.contact}
              >
                {t("docs.support")}
              </TurboLink>
            )}
          </section>
        ) : (
          Object.values(DocsCategory).map((category) => {
            const inCategory = articles.filter(
              (article) => article.category === category,
            );
            if (!inCategory.length) return null;

            return (
              <section
                key={category}
                aria-labelledby={`docs-${category}`}
                className="flex flex-col gap-4"
              >
                <h2 id={`docs-${category}`} className="text-xl font-semibold">
                  {t(`docs.category.${category}`)}
                </h2>
                <ArticleList articles={inCategory} />
              </section>
            );
          })
        )}
      </div>
    </Section>
  );
}

function ArticleList({ articles }: { articles: DocsArticle[] }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {articles.map((article) => (
        <li key={article.slug}>
          <TurboLink
            href={pathsConfig.marketing.docs.article(article.slug)}
            className="block h-full rounded-xl focus-visible:outline-2"
          >
            <Card className="hover:border-primary h-full transition-colors">
              <CardHeader>
                <CardTitle className="text-base">{article.title}</CardTitle>
                <CardDescription>{article.description}</CardDescription>
              </CardHeader>
            </Card>
          </TurboLink>
        </li>
      ))}
    </ul>
  );
}

const getArticles = (locale: string) =>
  getContentItems({
    collection: CollectionType.DOCS,
    locale,
    sortBy: "order",
    sortOrder: SortOrder.ASCENDING,
  }).items.filter((item) => !isContentHidden(CollectionType.DOCS, item.slug));

const readQuery = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value)?.trim().slice(0, 100) ?? "";

type DocsArticle = ReturnType<typeof getArticles>[number];

export async function generateMetadata({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const query = readQuery((await searchParams).q);
  const { t } = await getTranslation({ ns: "common", locale });

  return getMetadata({
    title: t("docs.label"),
    description: t("docs.description"),
    canonical: pathsConfig.marketing.docs.index,
    availableIn: getContentLocales(CollectionType.DOCS),
    // Search result pages are thin duplicates of the index.
    robots: query ? "noindex" : undefined,
  })({ params });
}
