import { redirect } from "next/navigation";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import {
  NoAgent,
  NoConversations,
} from "~/modules/analytics/components/analytics-empty";
import { AnalyticsError } from "~/modules/analytics/components/analytics-error";
import { PAGE } from "~/modules/analytics/components/analytics-frame";
import {
  InsightsSection,
  isInsightsEmpty,
} from "~/modules/analytics/components/insights-section";
import {
  OverviewNumbers,
  ResponseTimes,
} from "~/modules/analytics/components/overview-numbers";
import { ResolutionSection } from "~/modules/analytics/components/resolution-section";
import { TrendSection } from "~/modules/analytics/components/trend-section";
import { analyticsHref } from "~/modules/analytics/lib/query";
import { loadOverviewResult } from "~/modules/overview/components/overview-parts";

import type { ResolutionReport } from "~/modules/analytics/components/resolution-section";
import type { AnalyticsQuery } from "~/modules/analytics/lib/query";
import type { ResolutionChannel } from "~/modules/analytics/lib/resolution";
import type { Overview, T } from "~/modules/overview/components/overview-parts";

/** Everything under the toolbar: it loads again for each choice. */
export async function AnalyticsBody({
  slug,
  organizationId,
  query,
  canCreateAgent,
}: {
  slug: string;
  organizationId: string;
  query: AnalyticsQuery;
  canCreateAgent: boolean;
}) {
  const [{ t, i18n }, result, resolution] = await Promise.all([
    getTranslation({ ns: "dashboard" }),
    loadOverviewResult(
      organizationId,
      query.period,
      query.agentId ?? undefined,
    ),
    loadResolution(organizationId, query),
  ]);
  const paths = pathsConfig.dashboard.organization(slug);
  const href = (next: Partial<AnalyticsQuery>) =>
    analyticsHref(paths.analytics, { ...query, ...next });

  if (!result.ok) {
    // The agent is gone since the toolbar was drawn, or its list failed.
    if (query.agentId && result.notFound) redirect(href({ agentId: null }));
    return <AnalyticsError title={t("analytics.error.title")} />;
  }

  const { overview } = result;
  if (overview.setup.agentCount === 0) {
    return <NoAgent t={t} href={canCreateAgent ? paths.agents.new : null} />;
  }
  if (!hasNumbers(overview)) {
    return (
      <NoConversations
        t={t}
        setupHref={overview.setup.firstConversationAt ? null : paths.index}
        widenHref={query.period < 90 ? href({ period: 90 }) : null}
      />
    );
  }

  return (
    <AnalyticsSections
      t={t}
      locale={i18n.language}
      overview={overview}
      resolution={resolution}
      query={query}
      paths={paths}
      channelHref={(channel) => href({ channel })}
    />
  );
}

/**
 * Any number for the period: AI replies and ratings can land in it on
 * conversations that started earlier.
 */
const hasNumbers = ({ totals, csat }: Overview) =>
  totals.conversations > 0 || totals.aiReplies > 0 || csat.up + csat.down > 0;

/** The sections, from the numbers to the details behind them. */
export function AnalyticsSections({
  t,
  locale,
  overview,
  resolution,
  query,
  paths,
  channelHref,
}: {
  t: T;
  locale: string;
  overview: Overview;
  /** Null when it did not load. */
  resolution: ResolutionReport | null;
  query: Pick<AnalyticsQuery, "period" | "agentId">;
  paths: ReturnType<typeof pathsConfig.dashboard.organization>;
  channelHref: (channel: ResolutionChannel | null) => string;
}) {
  // Nothing is analysed yet: one line says it for both sections. A picked
  // channel keeps its own, with the filter that leads back.
  const isNothingAnalysed =
    resolution?.totals.analyzed === 0 &&
    !resolution.filter.channel &&
    isInsightsEmpty(overview.insights);
  return (
    <div className={PAGE}>
      <OverviewNumbers
        t={t}
        overview={overview}
        locale={locale}
        period={query.period}
        agentId={query.agentId}
        paths={paths}
      />
      <TrendSection
        t={t}
        overview={overview}
        locale={locale}
        period={query.period}
      />
      {isNothingAnalysed ? null : resolution ? (
        <ResolutionSection
          t={t}
          report={resolution}
          locale={locale}
          channelHref={channelHref}
        />
      ) : (
        <div className="bg-card rounded-xl border">
          <AnalyticsError title={t("analytics.resolution.error")} />
        </div>
      )}
      <InsightsSection
        t={t}
        insights={overview.insights}
        locale={locale}
        paths={paths}
        isAllEmpty={isNothingAnalysed}
      />
      <ResponseTimes t={t} sla={overview.sla} locale={locale} />
    </div>
  );
}

/** How conversations ended, or null when it did not load. */
async function loadResolution(
  organizationId: string,
  { period, agentId, channel }: AnalyticsQuery,
): Promise<ResolutionReport | null> {
  try {
    const res = await api.organizations[":id"].overview.resolution.$get({
      param: { id: organizationId },
      query: {
        days: String(period),
        ...(agentId ? { agentId } : {}),
        ...(channel ? { channel } : {}),
      },
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}
