import {
  type CollectionType,
  ContentStatus,
  getContentItems,
} from "@workspace/cms";
import { config } from "@workspace/i18n";

import { isContentHidden } from "./flagged-content";

type Collection = (typeof CollectionType)[keyof typeof CollectionType];

/**
 * Languages a published content item (or a whole collection, without a slug)
 * exists in. Pages and the sitemap both use it, so hreflang never advertises
 * a URL the sitemap leaves out or the site answers with 404.
 */
export const getContentLocales = (collection: Collection, slug?: string) =>
  config.locales.filter((locale) =>
    getContentItems({
      collection,
      status: ContentStatus.PUBLISHED,
      locale,
    }).items.some(
      (item) =>
        (!slug || item.slug === slug) &&
        !isContentHidden(collection, item.slug),
    ),
  );
