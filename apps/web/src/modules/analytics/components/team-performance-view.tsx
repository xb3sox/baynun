import { redirect } from "next/navigation";
import { Suspense } from "react";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import {
  AnalyticsFrame,
  ExportLink,
  PeriodLinks,
  TOOLBAR_FILTER,
} from "~/modules/analytics/components/analytics-frame";
import { TeamPerformanceBodySkeleton } from "~/modules/analytics/components/analytics-skeleton";
import { AnalyticsTabs } from "~/modules/analytics/components/analytics-tabs";
import { RangeFilter } from "~/modules/analytics/components/range-filter";
import { TeamPerformanceBody } from "~/modules/analytics/components/team-performance-body";
import { isAnalyticsAdmin } from "~/modules/analytics/lib/access";
import {
  DEFAULT_DAYS,
  parseTeamRange,
  presetOf,
  presetRange,
  TEAM_PRESETS,
  todayIn,
} from "~/modules/analytics/lib/range";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";

/**
 * Team performance (issue #519): per team member and per team, the
 * conversations handled, average (and median) first-response and resolution
 * times and CSAT for a date range in the workspace's time zone (the last 30
 * days by default), with a CSV export of the same range.
 */
export async function TeamPerformanceView({
  slug,
  organizationId,
  from,
  to,
}: {
  slug: string;
  organizationId: string;
  from: string | null;
  to: string | null;
}) {
  const [{ t }, timeZone, isAdmin] = await Promise.all([
    getTranslation({ ns: "dashboard" }),
    loadTimeZone(organizationId),
    isAnalyticsAdmin(organizationId),
  ]);
  const paths = pathsConfig.dashboard.organization(slug);
  const today = todayIn(timeZone);
  const range = parseTeamRange({ from, to }, today);
  // A reversed, too long or malformed range in the address bar: back to the
  // default instead of an error whose Retry would keep it.
  if (!range) redirect(paths.analyticsTeam);
  const query = new URLSearchParams({ ...range }).toString();

  return (
    <AnalyticsFrame
      header={
        <PageHeader title={t("analytics.heading")}>
          <AnalyticsTabs t={t} slug={slug} current="team" />
        </PageHeader>
      }
      testId="team-performance"
      toolbar={
        <>
          <PeriodLinks
            t={t}
            periods={TEAM_PRESETS}
            current={presetOf(range, today)}
            href={(days) =>
              days === DEFAULT_DAYS
                ? paths.analyticsTeam
                : `${paths.analyticsTeam}?${new URLSearchParams({ ...presetRange(days, today) }).toString()}`
            }
          />
          <RangeFilter
            key={query}
            path={paths.analyticsTeam}
            from={range.from}
            to={range.to}
            className={TOOLBAR_FILTER}
          />
          <ExportLink
            t={t}
            testId="team-performance-export"
            href={`/api/organizations/${encodeURIComponent(organizationId)}/overview/performance/export?${query}`}
          />
        </>
      }
    >
      <Suspense key={query} fallback={<TeamPerformanceBodySkeleton />}>
        <TeamPerformanceBody
          organizationId={organizationId}
          range={range}
          defaultHref={paths.analyticsTeam}
          teamsHref={isAdmin ? `${paths.members}?tab=teams` : null}
        />
      </Suspense>
    </AnalyticsFrame>
  );
}

/** Undefined when it did not load: the default zone stands in. */
async function loadTimeZone(id: string): Promise<string | undefined> {
  try {
    const res = await api.organizations[":id"]["time-zone"].$get({
      param: { id },
    });
    return res.ok ? (await res.json()).timeZone : undefined;
  } catch {
    return undefined;
  }
}
