import { CollectionType, ContentStatus, getContentItems } from "@workspace/cms";
import { SortOrder } from "@workspace/shared/constants";

import { isContentHidden } from "~/lib/flagged-content";

/** The posts a visitor can open, newest first. */
export const getPosts = (locale: string) =>
  getContentItems({
    collection: CollectionType.BLOG,
    sortBy: "publishedAt",
    sortOrder: SortOrder.DESCENDING,
    status: ContentStatus.PUBLISHED,
    locale,
  }).items.filter((item) => !isContentHidden(CollectionType.BLOG, item.slug));

export type BlogPost = ReturnType<typeof getPosts>[number];

/** Drafts carry the logo until they get a picture: that is no cover. */
const PLACEHOLDER = "/images/logo.png";

export const getCover = ({ thumbnail }: Pick<BlogPost, "thumbnail">) =>
  thumbnail === PLACEHOLDER ? null : thumbnail;
