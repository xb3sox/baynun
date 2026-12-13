"use client";

import { useEffect } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Skeleton } from "@workspace/ui-web/skeleton";

import type { CannedReply } from "../lib/canned";

export const cannedOptionId = (listId: string, index: number) =>
  `${listId}-option-${index}`;

/**
 * The `/` picker above the reply box. Focus stays in the textarea (a combobox
 * pattern): the composer owns the keys and points `aria-activedescendant` at
 * the active option; the pointer inserts without taking focus.
 */
export function CannedPicker({
  listId,
  status,
  replies,
  query,
  activeIndex,
  canManage,
  onPick,
  onRetry,
  onManage,
}: {
  listId: string;
  status: "loading" | "error" | "ready";
  replies: CannedReply[];
  query: string;
  activeIndex: number;
  canManage: boolean;
  onPick: (reply: CannedReply) => void;
  onRetry: () => void;
  onManage: () => void;
}) {
  const { t } = useTranslation("dashboard");

  useEffect(() => {
    document
      .getElementById(cannedOptionId(listId, activeIndex))
      ?.scrollIntoView({ block: "nearest" });
  }, [listId, activeIndex]);

  return (
    <div className="bg-popover text-popover-foreground flex max-h-48 flex-col overflow-hidden rounded-md border shadow-sm">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {status === "loading" ? (
          <div
            role="status"
            aria-label={t("inbox.canned.listLabel")}
            className="p-2"
          >
            <Skeleton className="h-9 w-full" />
          </div>
        ) : status === "error" ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 p-3 text-sm"
          >
            <div className="flex flex-col gap-0.5">
              <span>{t("inbox.canned.loadError")}</span>
              <span className="text-muted-foreground">
                {t("loadError.fix")}
              </span>
            </div>
            <Button type="button" size="xs" variant="outline" onClick={onRetry}>
              {t("inbox.retry")}
            </Button>
          </div>
        ) : replies.length === 0 ? (
          <p role="status" className="text-muted-foreground p-3 text-sm">
            {query
              ? t("inbox.canned.noMatch", { query })
              : `${t("inbox.canned.empty")} ${
                  canManage
                    ? t("inbox.canned.emptyAdminHint")
                    : t("inbox.canned.emptyMemberHint")
                }`}
          </p>
        ) : (
          <div
            id={listId}
            role="listbox"
            aria-label={t("inbox.canned.listLabel")}
          >
            {replies.map((reply, index) => (
              <div
                key={reply.id}
                id={cannedOptionId(listId, index)}
                role="option"
                tabIndex={-1}
                aria-selected={index === activeIndex}
                // Keep focus (and the caret) in the reply box.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onPick(reply)}
                className={cn(
                  "flex cursor-pointer flex-col gap-0.5 px-3 py-2",
                  index === activeIndex && "bg-accent text-accent-foreground",
                )}
              >
                <span dir="auto" className="truncate text-sm font-medium">
                  {reply.title}
                </span>
                <span
                  dir="auto"
                  className="text-muted-foreground truncate text-xs"
                >
                  {reply.body}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="text-muted-foreground flex items-center justify-between gap-2 border-t px-3 py-1.5 text-xs">
        <span className="max-sm:sr-only">{t("inbox.canned.hint")}</span>
        {canManage ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onManage}
          >
            {t("inbox.canned.manage")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
