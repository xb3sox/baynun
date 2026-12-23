"use client";

import { parseAsStringLiteral, useQueryState } from "nuqs";

import { ContentTag } from "@workspace/cms";
import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";

export const TagsPicker = () => {
  const { t } = useTranslation("marketing");
  const [activeTag, setActiveTag] = useQueryState("tag", {
    ...parseAsStringLiteral(Object.values(ContentTag)),
    shallow: false,
    history: "push",
  });

  return (
    <div className="mx-auto flex flex-wrap items-center justify-center gap-1.5">
      <Button
        size="sm"
        variant={!activeTag ? "default" : "outline"}
        className="rounded-xl px-4"
        aria-pressed={!activeTag}
        onClick={() => setActiveTag(null)}
      >
        {t("blog.all")}
      </Button>
      {Object.values(ContentTag).map((tag) => (
        <Button
          key={tag}
          aria-pressed={tag === activeTag}
          variant={tag === activeTag ? "default" : "outline"}
          size="sm"
          className={cn("rounded-xl px-4", {
            "border-primary border": tag === activeTag,
          })}
          onClick={() =>
            activeTag === tag ? setActiveTag(null) : setActiveTag(tag)
          }
        >
          {t(`blog.tag.${tag}`)}
        </Button>
      ))}
    </div>
  );
};
