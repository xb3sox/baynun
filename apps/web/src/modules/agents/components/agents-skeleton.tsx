"use client";

import { usePathname } from "next/navigation";

import { useTranslation } from "@workspace/i18n";

import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { SegmentLoading } from "~/modules/common/states/segment-loading";

import { AgentsListSkeleton } from "./agents-list";

/** The page's title, the same while loading and after. */
export function useAgentsHeader() {
  const { t } = useTranslation("dashboard");
  return {
    title: t("agents.listTitle"),
    // Title and button share a line on a phone, as on Contacts.
    className:
      "max-sm:[&>div]:min-h-11 max-sm:[&>div]:flex-row max-sm:[&>div]:items-center max-sm:[&>div]:justify-between",
  };
}

export function AgentsListLoading() {
  const { t } = useTranslation("common");
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{t("loading")}</span>
      <AgentsListSkeleton />
    </div>
  );
}

/** The page before the workspace and its agents are known. */
export function AgentsSkeleton() {
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader {...useAgentsHeader()} />
      <AgentsListLoading />
    </div>
  );
}

/**
 * `loading.tsx` of the list. Next.js also shows it on the way into a page
 * below, which draws its own shape.
 */
export function AgentsLoading() {
  const isList = /\/agents\/?$/.test(usePathname() ?? "");
  return isList ? <AgentsSkeleton /> : <SegmentLoading shape="agents" />;
}
