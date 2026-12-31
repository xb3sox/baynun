import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { SegmentedLink, SegmentedLinks } from "@workspace/ui-web/segmented";

import { TurboLink } from "~/modules/common/turbo-link";

import type { ReactNode } from "react";
import type { T } from "~/modules/overview/components/overview-parts";
import type { OverviewPeriod } from "~/modules/overview/lib/format";

/** The room between the parts of both pages, and of both while they load. */
export const PAGE = "flex w-full min-w-0 flex-col gap-4 md:gap-6";
/** One row on a desktop. On a phone the filter takes the second one. */
export const TOOLBAR = "flex w-full flex-wrap items-center gap-2";
export const TOOLBAR_FILTER = "max-md:order-last max-md:w-full";

/**
 * What the overview and team performance share: the title, the two pages and
 * the row of choices, all in the same place, so changing the page or the
 * period moves nothing. The numbers load below it.
 */
export function AnalyticsFrame({
  header,
  testId,
  toolbar,
  children,
}: {
  /** The page header with the `AnalyticsTabs` in it. */
  header: ReactNode;
  testId?: string;
  /** Left out while there is nothing to choose from. */
  toolbar?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={PAGE} data-testid={testId}>
      {header}
      {toolbar ? <div className={TOOLBAR}>{toolbar}</div> : null}
      {children}
    </div>
  );
}

/** 7, 30 or 90 days. Each is its own address. */
export function PeriodLinks({
  t,
  periods,
  current,
  href,
}: {
  t: T;
  periods: readonly OverviewPeriod[];
  /** None while the dates are the person's own. */
  current: OverviewPeriod | undefined;
  href: (days: OverviewPeriod) => string;
}) {
  return (
    <SegmentedLinks label={t("home.periodLabel")} className="max-md:flex-1">
      {periods.map((days) => (
        <SegmentedLink
          key={days}
          isCurrent={days === current}
          render={
            <TurboLink
              href={href(days)}
              aria-label={t(`home.period.${days}`)}
            />
          }
        >
          {t(`analytics.period.short.${days}`)}
        </SegmentedLink>
      ))}
    </SegmentedLinks>
  );
}

/** Downloads what the page shows. A phone has room for the icon only. */
export function ExportLink({
  t,
  href,
  testId,
}: {
  t: T;
  href: string;
  testId: string;
}) {
  return (
    <a
      href={href}
      download
      data-testid={testId}
      className={buttonVariants({
        variant: "outline",
        className: "ms-auto max-md:size-11 max-md:px-0",
      })}
    >
      <Icons.Download aria-hidden />
      <span className="max-md:sr-only">{t("analytics.export")}</span>
    </a>
  );
}
