"use client";

import { useParams, usePathname } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { agentTabOf } from "../lib/playground";

import type { AgentTab } from "../lib/playground";

/** The header and tabs while the agent loads. */
export function AgentNavSkeleton() {
  const { t } = useTranslation("common");
  const { agentId } = useParams<{ agentId: string }>();
  const tab = agentTabOf(usePathname(), agentId);
  return (
    <div role="status" aria-busy="true" className="flex w-full flex-col gap-4">
      <span className="sr-only">{t("loading")}</span>
      <AgentHeaderSkeleton tab={tab} />
    </div>
  );
}

/** The header's own shape, so nothing moves when the agent loads. */
export function AgentHeaderSkeleton({ tab }: { tab: AgentTab }) {
  return (
    <>
      <div aria-hidden className="flex items-start gap-3">
        <Skeleton className="size-11 shrink-0 rounded-full" />
        <div className="flex h-14.25 min-w-0 flex-1 flex-col gap-2 pt-1 max-sm:h-13.25">
          <Skeleton className="h-6 w-52 max-w-full" />
          <Skeleton className="h-4 w-36" />
        </div>
      </div>
      <AgentTabsSkeleton tab={tab} />
    </>
  );
}

/**
 * Edge to edge on a phone, so nothing shows beside the row while it stays.
 * With large text the row scrolls in itself, not the page. Its line is a
 * shadow: a scrolling row would cut a tab that lies over a border.
 */
export const MAIN_ROW =
  "no-scrollbar bg-background flex shrink-0 overflow-x-auto shadow-[inset_0_-1px_0_var(--border)] max-md:sticky max-md:top-(--shell-top,0px) max-md:-mx-4 max-md:px-4 sm:max-md:-mx-6 sm:max-md:px-6";

export const SECOND_ROW =
  "flex shrink-0 items-center justify-between gap-3 max-md:-my-2 max-md:h-11 md:h-6";

const TAB_WIDTHS = ["w-10", "w-18", "w-18", "w-14"] as const;

function AgentTabsSkeleton({ tab }: { tab: AgentTab }) {
  // Version history has a second row on a phone only.
  const hasPages = tab !== "releases";
  return (
    <>
      <div aria-hidden className={cn(MAIN_ROW, "gap-6")}>
        {TAB_WIDTHS.map((width, index) => (
          <div
            key={index}
            className="flex h-10 items-center max-md:h-11 max-sm:flex-auto max-sm:justify-center"
          >
            <Skeleton className={cn("h-3 rounded-full", width)} />
          </div>
        ))}
      </div>
      <div aria-hidden className={cn(SECOND_ROW, !hasPages && "md:hidden")}>
        <div className="flex gap-5">
          <Skeleton className="h-3 w-18 rounded-full" />
          <Skeleton className="h-3 w-12 rounded-full max-md:hidden" />
        </div>
      </div>
    </>
  );
}
