import type { ResolutionChannel } from "~/modules/analytics/lib/resolution";
import type { OverviewPeriod } from "~/modules/overview/lib/format";

/** What the overview's address says: the period and the two filters. */
export interface AnalyticsQuery {
  readonly period: OverviewPeriod;
  readonly agentId: string | null;
  readonly channel: ResolutionChannel | null;
}

/** The overview's address for these choices. */
export function analyticsHref(
  path: string,
  { period, agentId, channel }: AnalyticsQuery,
) {
  return `${path}?${new URLSearchParams({
    period: String(period),
    ...(agentId ? { agent: agentId } : {}),
    ...(channel ? { channel } : {}),
  }).toString()}`;
}
