import { cn } from "@workspace/ui";
import { Stat, StatStrip } from "@workspace/ui-web/stat-strip";

import {
  PAGE,
  TOOLBAR,
  TOOLBAR_FILTER,
} from "~/modules/analytics/components/analytics-frame";
import { TABS_ROW } from "~/modules/analytics/components/analytics-tabs";
import { ChartBones } from "~/modules/analytics/components/chart-bones";
import {
  PANE,
  PANES,
  SHARES,
} from "~/modules/analytics/components/insight-parts";
import { PERFORMANCE_COLUMNS } from "~/modules/analytics/components/performance-table";
import { CARD, TREND_GRID } from "~/modules/analytics/components/trend-section";
import { STAT, STRIP } from "~/modules/analytics/lib/strip";
import { Bone } from "~/modules/common/states/skeletons";

import type { AnalyticsTab } from "~/modules/analytics/components/analytics-tabs";

/** The overview while it loads: in the shape of the whole page. */
export function AnalyticsSkeleton() {
  return (
    <LoadingFrame current="overview">
      <AnalyticsBodySkeleton />
    </LoadingFrame>
  );
}

/** Team performance while it loads (issue #519). */
export function TeamPerformanceSkeleton() {
  return (
    <LoadingFrame current="team">
      <TeamPerformanceBodySkeleton />
    </LoadingFrame>
  );
}

function LoadingFrame({
  current,
  children,
}: {
  current: AnalyticsTab;
  children: React.ReactNode;
}) {
  return (
    <div aria-hidden className={PAGE}>
      <div className="flex flex-col gap-4">
        <Line width="w-28" className="text-xl sm:text-2xl" />
        <div className={TABS_ROW}>
          {["w-16", "w-28"].map((width) => (
            <div
              key={width}
              className="-mb-px flex h-10 items-center max-md:h-11"
            >
              <Line width={width} />
            </div>
          ))}
        </div>
      </div>
      <div className={TOOLBAR}>
        <Bone className="h-9 w-56 rounded-lg max-md:h-11 max-md:flex-1" />
        <Bone
          className={cn(
            "h-9 rounded-md max-md:h-11",
            current === "team" ? "md:w-64" : "md:w-36",
            TOOLBAR_FILTER,
          )}
        />
        <Bone className="ms-auto h-9 w-32 rounded-md max-md:size-11" />
      </div>
      {children}
    </div>
  );
}

const times = (count: number) => Array.from({ length: count }, (_, i) => i);

/** A bar in the middle of one line of text, as tall as that line will be. */
function Line({ width, className }: { width: string; className?: string }) {
  return (
    <span className={cn("flex h-lh min-w-0 items-center", className)}>
      <Bone className={cn("block h-3 max-w-full rounded-full", width)} />
    </span>
  );
}

const NAME_WIDTHS = ["w-20", "w-28", "w-24", "w-16"] as const;
const nameWidth = (index: number) => NAME_WIDTHS[index % NAME_WIDTHS.length]!;

/** The overview's numbers, trend, channels and results, not there yet. */
export function AnalyticsBodySkeleton() {
  return (
    <div aria-hidden className={PAGE}>
      <div className="flex flex-col gap-2">
        <StatStrip className={STRIP}>
          {times(5).map((index) => (
            <Stat
              key={index}
              className={STAT}
              label={<Line width="w-28" />}
              value={<Line width="w-12" />}
              hint={
                <>
                  <Line width="w-24" />
                  <Line width="w-20" className="max-lg:hidden" />
                  {/* The way to the unanswered questions. */}
                  {index === 2 ? <Line width="w-24" className="mt-1" /> : null}
                </>
              }
            />
          ))}
        </StatStrip>
        <Line width="w-52" className="text-xs" />
      </div>
      <div className={TREND_GRID}>
        <div className={cn(CARD, "md:p-5 lg:col-span-2")}>
          <Line width="w-40" className="text-base" />
          <ChartBones />
        </div>
        <div className={cn(CARD, "md:p-5")}>
          <Line width="w-44" className="text-base" />
          <SharesBones rows={3} />
        </div>
      </div>
      <SectionBones>
        <div className={PANES}>
          {times(3).map((index) => (
            <div key={index} className={PANE}>
              <Line width="w-28" className="text-sm" />
              <SharesBones rows={4} />
            </div>
          ))}
        </div>
      </SectionBones>
    </div>
  );
}

/** The people and the teams, a row each, before they are counted. */
export function TeamPerformanceBodySkeleton() {
  return (
    <div aria-hidden className={PAGE}>
      <SectionBones>
        <RowsBones rows={4} />
      </SectionBones>
      <SectionBones>
        <RowsBones rows={2} />
      </SectionBones>
    </div>
  );
}

function SectionBones({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 pt-2">
      <Line width="w-40" className="min-h-9 text-base" />
      {children}
    </div>
  );
}

function SharesBones({ rows }: { rows: number }) {
  return (
    <div className={SHARES}>
      {times(rows).map((index) => (
        <div key={index} className="flex flex-col gap-1.5 text-sm">
          <div className="flex justify-between gap-4">
            <Line width={nameWidth(index)} />
            <Line width="w-14" />
          </div>
          <Bone className="h-1.5 w-full rounded-full" />
        </div>
      ))}
    </div>
  );
}

function RowsBones({ rows }: { rows: number }) {
  return (
    <div className="bg-card divide-y overflow-hidden rounded-xl border text-sm">
      <div className="flex h-10 items-center px-4 max-lg:hidden">
        <Line width="w-20" className="w-1/3" />
        {PERFORMANCE_COLUMNS.map((key) => (
          <Line key={key} width="w-20" className="flex-1 justify-end" />
        ))}
      </div>
      {times(rows).map((index) => (
        <div
          key={index}
          className="flex px-4 max-lg:flex-col max-lg:gap-1.5 max-lg:py-3 lg:h-15 lg:items-center"
        >
          <Line width={nameWidth(index)} className="lg:w-1/3" />
          {PERFORMANCE_COLUMNS.map((key) => (
            <div
              key={key}
              className="flex justify-between lg:flex-1 lg:justify-end"
            >
              <Line width="w-32" className="lg:hidden" />
              <Line width="w-12" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
