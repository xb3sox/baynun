import { CollectionType, DocsCategory, getContentItems } from "@workspace/cms";
import { SortOrder } from "@workspace/shared/constants";

import { claims } from "~/config/claims";
import { isContentHidden } from "~/lib/flagged-content";

/** Every help article people may read, in the order of the help centre. */
export const getArticles = (locale: string) => {
  const items = getContentItems({
    collection: CollectionType.DOCS,
    locale,
    sortBy: "order",
    sortOrder: SortOrder.ASCENDING,
  }).items.filter((item) => !isContentHidden(CollectionType.DOCS, item.slug));

  return Object.values(DocsCategory).flatMap((category) =>
    items.filter((item) => item.category === category),
  );
};

export type DocsArticle = ReturnType<typeof getArticles>[number];

/** The articles under their category, without empty categories. */
export const groupArticles = (articles: readonly DocsArticle[]) =>
  Object.values(DocsCategory)
    .map((category) => ({
      category,
      articles: articles.filter((article) => article.category === category),
    }))
    .filter((group) => group.articles.length > 0);

/** Guides to something customers cannot use yet: a list must say so. */
const NOT_OPEN: Partial<Record<string, boolean>> = {
  "connect-whatsapp": !claims.whatsappLive,
  "salla-store": !claims.orderStatusLive,
};

export const isNotOpen = (slug: string): boolean => NOT_OPEN[slug] ?? false;
