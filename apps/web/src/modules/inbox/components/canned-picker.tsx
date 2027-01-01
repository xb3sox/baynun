"use client";

import { useEffect } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { RetryButton } from "@workspace/ui-web/error-retry";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { ONE_LINE } from "../lib/one-line";
import { Key } from "./shortcuts";

import type { CannedReply } from "../lib/canned";

export const cannedOptionId = (listId: string, index: number) =>
  `${listId}-option-${index}`;

const KEYS = [
  { key: "↑↓", does: "move" },
  { key: "Enter", does: "insert" },
  { key: "Esc", does: "close" },
] as const;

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
  /** Returns the new attempt, so the button can show it. */
  onRetry: () => unknown;
  onManage: () => void;
}) {
  const { t } = useTranslation("dashboard");

  useEffect(() => {
    document
      .getElementById(cannedOptionId(listId, activeIndex))
      ?.scrollIntoView({ block: "nearest" });
  }, [listId, activeIndex]);

  return (
    <div className="bg-popover text-popover-foreground flex max-h-[min(20rem,45dvh)] flex-col overflow-hidden rounded-xl border max-md:max-h-[min(16rem,32dvh)]">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {status === "loading" ? (
          <div
            role="status"
            aria-label={t("inbox.canned.listLabel")}
            className="flex flex-col gap-3 p-3"
          >
            {["w-1/3", "w-1/2", "w-2/5"].map((width) => (
              <div key={width} className="flex flex-col gap-1.5">
                <Skeleton className={cn("h-4", width)} />
                <Skeleton className="h-3.5 w-4/5" />
              </div>
            ))}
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
            <RetryButton label={t("inbox.retry")} onRetry={onRetry} />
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
            className="py-1"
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
                  "mx-1 flex min-h-11 cursor-pointer flex-col justify-center rounded-md px-2 py-1.5",
                  index === activeIndex && "bg-accent text-accent-foreground",
                )}
              >
                <span
                  dir="auto"
                  className={cn(ONE_LINE, "text-sm font-medium")}
                >
                  {reply.title}
                </span>
                <span
                  dir="auto"
                  className={cn(ONE_LINE, "text-muted-foreground text-xs")}
                >
                  {reply.body}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="text-muted-foreground flex items-center justify-between gap-3 border-t py-1 ps-3 pe-1 text-xs">
        {/* A phone has no such keys. */}
        <p className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 max-sm:hidden">
          {KEYS.map(({ key, does }) => (
            <span key={does} className="flex items-center gap-1.5">
              <Key>{key}</Key>
              {t(`inbox.canned.keys.${does}`)}
            </span>
          ))}
        </p>
        {canManage ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="ms-auto"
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
