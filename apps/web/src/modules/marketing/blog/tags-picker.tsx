"use client";

import { parseAsStringLiteral, useQueryState } from "nuqs";

import { ContentTag } from "@workspace/cms";
import { useTranslation } from "@workspace/i18n";

import styles from "./blog.module.css";

interface TagsPickerProps {
  /** Only topics that have a post. */
  readonly tags: readonly ContentTag[];
}

export const TagsPicker = ({ tags }: TagsPickerProps) => {
  const { t } = useTranslation("marketing");
  const [activeTag, setActiveTag] = useQueryState("tag", {
    ...parseAsStringLiteral(Object.values(ContentTag)),
    shallow: false,
    history: "push",
  });

  return (
    <div className={styles.tags}>
      <button
        type="button"
        aria-pressed={!activeTag}
        onClick={() => setActiveTag(null)}
      >
        {t("blog.all")}
      </button>
      {tags.map((tag) => (
        <button
          key={tag}
          type="button"
          aria-pressed={tag === activeTag}
          onClick={() => setActiveTag(activeTag === tag ? null : tag)}
        >
          {t(`blog.tag.${tag}`)}
        </button>
      ))}
    </div>
  );
};
