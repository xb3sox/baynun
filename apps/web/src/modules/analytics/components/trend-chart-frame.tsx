"use client";

import { useTranslation } from "@workspace/i18n";
import { ChartFrame } from "@workspace/ui-web/chart-frame";

import { isWeekly, toWeeks } from "~/modules/analytics/lib/weeks";
import { formatDay } from "~/modules/overview/lib/format";

interface TrendChartProps {
  series: readonly {
    date: string;
    conversations: number;
    handedOff: number;
  }[];
  /** Also draw what was passed on to the team. Left out while it is none. */
  withHandoffs: boolean;
  /** The days it covers, under the chart. */
  summary: string | null;
  emptyMessage: string;
}

/**
 * Conversations per day, or per week when there are too many days for bars.
 * Never a line: nothing happened between two counts. The frame turns it around in Arabic and holds the same numbers in a
 * table for screen readers.
 */
export default function TrendChartFrame({
  series,
  withHandoffs,
  summary,
  emptyMessage,
}: TrendChartProps) {
  const { t, i18n } = useTranslation("dashboard");
  const locale = i18n.language;
  const weekly = isWeekly(series);
  return (
    <ChartFrame
      kind="bar"
      data={weekly ? toWeeks(series) : series}
      xKey="date"
      xLabel={t(weekly ? "analytics.chart.week" : "home.chart.date")}
      series={[
        { key: "conversations", label: t("home.chart.conversations") },
        ...(withHandoffs
          ? [{ key: "handedOff", label: t("home.metrics.handedOff") }]
          : []),
      ]}
      locale={locale}
      digits="latn"
      dir={i18n.dir(locale)}
      formatX={(value) => formatDay(String(value), locale)}
      summary={summary}
      emptyMessage={emptyMessage}
      integer
      // The same indigo as the channel bars beside it.
      className="[--chart-1:var(--primary)]"
      // Recharts 3 draws these labels outside the group the shared style names.
      chartClassName="[&_.recharts-cartesian-axis-tick-value]:fill-muted-foreground"
    />
  );
}
