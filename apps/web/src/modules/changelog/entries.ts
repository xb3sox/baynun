import { CollectionType, ContentStatus, getContentItems } from "@workspace/cms";
import { SortOrder } from "@workspace/shared/constants";

/** Published changelog entries in a language, newest first. */
export const getChangelogEntries = (locale: string) =>
  getContentItems({
    collection: CollectionType.CHANGELOG,
    status: ContentStatus.PUBLISHED,
    sortBy: "publishedAt",
    sortOrder: SortOrder.DESCENDING,
    locale,
  }).items;

/** ISO date of the newest published entry in a language, for the unread dot. */
export const getLatestChangelogAt = (locale: string) =>
  getChangelogEntries(locale)[0]?.publishedAt.toISOString() ?? null;
