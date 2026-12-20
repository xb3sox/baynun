import { CollectionType } from "@workspace/cms";

import env from "../../env.config";
import { isComparisonsPublished } from "../config/comparisons";

type Collection = (typeof CollectionType)[keyof typeof CollectionType];

/**
 * Content about a feature that ships dark, by collection and slug, with the
 * check that turns it on. While off it is no page, list entry, hreflang or
 * sitemap URL (issue #771).
 */
const FLAGGED_CONTENT: Partial<
  Record<Collection, Record<string, () => boolean>>
> = {
  [CollectionType.DOCS]: {
    "connect-zapier": () => env.ZAPIER_ENABLED === true,
  },
  // Posts that name a competitor follow the competitor-pages flag (#849).
  [CollectionType.BLOG]: {
    "chatbase-vs-baynun": isComparisonsPublished,
  },
};

export const isContentHidden = (
  collection: Collection,
  slug: string,
): boolean => {
  const isEnabled = FLAGGED_CONTENT[collection]?.[slug];
  return isEnabled ? !isEnabled() : false;
};
