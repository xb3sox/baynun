import { Skeleton } from "@workspace/ui-web/skeleton";
import { TableSkeleton } from "@workspace/ui-web/table-skeleton";

import { getTranslation } from "~/lib/i18n";
import {
  AnalyticsSkeleton,
  TeamPerformanceSkeleton,
} from "~/modules/analytics/components/analytics-skeleton";
import { SettingsTabsSlot } from "~/modules/common/layout/dashboard/settings-tabs";
import { HomeSkeleton } from "~/modules/overview/components/home-skeleton";

/**
 * `loading.tsx` bodies for the organization dashboard: each one has the shape
 * of the page it stands in for, inside one status region with a localized
 * screen-reader label.
 */
const SHAPES = {
  home: () => <HomeSkeleton />,
  analytics: () => <AnalyticsSkeleton />,
  teamPerformance: () => <TeamPerformanceSkeleton />,
  agents: () => (
    <>
      <HeaderSkeleton action />
      <div className="grid gap-4 md:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-44 w-full" />
        ))}
      </div>
    </>
  ),
  leads: () => (
    <>
      <HeaderSkeleton />
      <FiltersSkeleton />
      {/* No label: the SegmentLoading wrapper is the one status region. */}
      <TableSkeleton columns={6} />
    </>
  ),
  appointments: () => (
    <>
      <HeaderSkeleton />
      <FiltersSkeleton />
      {/* Compact tile rows on one surface (#289). */}
      <div className="flex flex-col gap-0.5 rounded-lg border p-1.5">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-14 w-full" />
        ))}
      </div>
    </>
  ),
  inbox: () => (
    <div className="flex min-h-[32rem] overflow-hidden rounded-lg border">
      <div className="flex w-full flex-col border-e lg:w-80">
        <div className="flex flex-col gap-3 border-b p-3">
          <Skeleton className="h-6 w-24" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex gap-3 border-b px-3 py-3">
            <Skeleton className="size-8 shrink-0 rounded-full" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-4 w-4/5" />
            </div>
          </div>
        ))}
      </div>
      <div className="hidden flex-1 flex-col gap-4 p-6 lg:flex">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-16 w-2/3" />
        <Skeleton className="ms-auto h-16 w-2/3" />
      </div>
    </div>
  ),
  settings: () => (
    <div className="flex flex-col gap-6">
      {Array.from({ length: 3 }, (_, i) => (
        <Skeleton key={i} className="h-40 w-full" />
      ))}
    </div>
  ),
  // A settings section: its tabs stay put below the title while it loads (#292).
  settingsSection: () => (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-4">
        <HeaderSkeleton />
        <SettingsTabsSlot />
      </div>
      {Array.from({ length: 3 }, (_, i) => (
        <Skeleton key={i} className="h-40 w-full" />
      ))}
    </div>
  ),
} as const;

type SegmentShape = keyof typeof SHAPES;

export async function SegmentLoading({ shape }: { shape: SegmentShape }) {
  const { t } = await getTranslation({ ns: "common" });
  return (
    <div
      role="status"
      aria-busy="true"
      className="flex w-full min-w-0 flex-col gap-6"
    >
      <span className="sr-only">{t("loading")}</span>
      {SHAPES[shape]()}
    </div>
  );
}

function HeaderSkeleton({ action = false }: { action?: boolean }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      {action ? <Skeleton className="h-9 w-32" /> : null}
    </div>
  );
}

function FiltersSkeleton() {
  return (
    <div className="bg-card flex flex-col gap-3 rounded-lg border p-3 sm:p-4">
      <div className="flex flex-col gap-3 sm:flex-row">
        <Skeleton className="h-9 w-full sm:w-64" />
        <Skeleton className="h-9 w-full sm:w-48" />
        <Skeleton className="h-9 w-full sm:w-80" />
      </div>
      <div className="flex gap-2">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-8 w-20" />
        ))}
      </div>
    </div>
  );
}
