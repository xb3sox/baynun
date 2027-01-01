import { redirect } from "next/navigation";
import { Suspense } from "react";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { AgentFilter } from "~/modules/analytics/components/agent-filter";
import { AnalyticsBody } from "~/modules/analytics/components/analytics-body";
import { NoAgent } from "~/modules/analytics/components/analytics-empty";
import {
  AnalyticsFrame,
  ExportLink,
  PeriodLinks,
  TOOLBAR_FILTER,
} from "~/modules/analytics/components/analytics-frame";
import { AnalyticsBodySkeleton } from "~/modules/analytics/components/analytics-skeleton";
import { AnalyticsTabs } from "~/modules/analytics/components/analytics-tabs";
import { isAnalyticsAdmin } from "~/modules/analytics/lib/access";
import { analyticsHref } from "~/modules/analytics/lib/query";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { ANALYTICS_PERIODS } from "~/modules/overview/lib/format";

import type { AnalyticsQuery } from "~/modules/analytics/lib/query";

/**
 * Workspace Analytics (issue #89): the period's numbers against the period
 * before, a daily chart, volume by channel, how conversations ended (#607)
 * and what customers said (#477). Issue #105: filtered to one agent through
 * `?agent=`, and downloadable as CSV for the same period and agent.
 *
 * The title and the choices stand outside the part that loads, so a new
 * period changes the numbers and nothing else.
 */
export async function AnalyticsView({
  slug,
  organizationId,
  query,
}: {
  slug: string;
  organizationId: string;
  query: AnalyticsQuery;
}) {
  const [{ t }, agents, canCreate] = await Promise.all([
    getTranslation({ ns: "dashboard" }),
    loadAgents(organizationId),
    isAnalyticsAdmin(organizationId),
  ]);
  const paths = pathsConfig.dashboard.organization(slug);
  const { period, agentId } = query;
  const href = (next: Partial<AnalyticsQuery>) =>
    analyticsHref(paths.analytics, { ...query, ...next });

  const header = (
    <PageHeader title={t("analytics.heading")}>
      <AnalyticsTabs t={t} slug={slug} current="overview" />
    </PageHeader>
  );

  if (agents?.length === 0) {
    return (
      <AnalyticsFrame header={header}>
        <NoAgent t={t} href={canCreate ? paths.agents.new : null} />
      </AnalyticsFrame>
    );
  }
  // A stale or foreign `?agent=` (deleted agent, old bookmark): drop the
  // filter instead of an error whose Retry would keep it.
  if (agentId && agents && !agents.some((row) => row.id === agentId)) {
    redirect(href({ agentId: null }));
  }

  return (
    <AnalyticsFrame
      header={header}
      toolbar={
        <>
          <PeriodLinks
            t={t}
            periods={ANALYTICS_PERIODS}
            current={period}
            href={(days) => href({ period: days })}
          />
          {agents && agents.length > 1 ? (
            <AgentFilter
              label={t("analytics.filter.agent")}
              value={agentId ?? ""}
              className={TOOLBAR_FILTER}
              options={[
                {
                  value: "",
                  label: t("analytics.filter.allAgents"),
                  href: href({ agentId: null }),
                },
                ...agents.map((row) => ({
                  value: row.id,
                  label: row.name,
                  href: href({ agentId: row.id }),
                })),
              ]}
            />
          ) : null}
          <ExportLink
            t={t}
            testId="analytics-export"
            href={`/api/organizations/${encodeURIComponent(organizationId)}/overview/export?${new URLSearchParams(
              { days: String(period), ...(agentId ? { agentId } : {}) },
            ).toString()}`}
          />
        </>
      }
    >
      <Suspense key={href({})} fallback={<AnalyticsBodySkeleton />}>
        <AnalyticsBody
          slug={slug}
          organizationId={organizationId}
          query={query}
          canCreateAgent={canCreate}
        />
      </Suspense>
    </AnalyticsFrame>
  );
}

interface AgentName {
  id: string;
  name: string;
}

/** Every agent, the first made first, or null when they did not load. */
async function loadAgents(organizationId: string): Promise<AgentName[] | null> {
  const agents: AgentName[] = [];
  let cursor: string | null = null;
  try {
    do {
      const res: Awaited<ReturnType<typeof agentsPage>> = await agentsPage(
        organizationId,
        cursor,
      );
      if (!res.ok) return null;
      const page = await res.json();
      agents.push(...page.agents.map(({ id, name }) => ({ id, name })));
      cursor = page.nextCursor;
    } while (cursor);
  } catch {
    return null;
  }
  return agents.reverse();
}

const agentsPage = (id: string, cursor: string | null) =>
  api.organizations[":id"].agents.$get({
    param: { id },
    query: cursor ? { cursor } : {},
  });
