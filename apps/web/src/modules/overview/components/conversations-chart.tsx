"use client";

import { useTranslation } from "@workspace/i18n";
import { ChartFrame } from "@workspace/ui-web/chart-frame";

import { formatDay } from "../lib/format";

export interface ConversationsChartProps {
  series: readonly {
    date: string;
    conversations: number;
    handedOff?: number;
  }[];
  /** Also draw the conversations handed to the team, next to each day's total. */
  withHandoffs?: boolean;
  /** Figcaption under the chart. */
  summary: React.ReactNode;
  /** Shown instead of a flat zero line when the period has no conversations. */
  emptyMessage: React.ReactNode;
}

/**
 * Conversations per day as an area chart through the shared `ChartFrame`
 * (issue #291): it flips for RTL, formats numbers in the UI language's
 * digits and swaps an all-zero period for a no-data state. The drawing is
 * hidden from assistive tech; the frame carries a figcaption and a
 * screen-reader table with the same numbers.
 */
export default function ConversationsChart({
  series,
  withHandoffs = false,
  summary,
  emptyMessage,
}: ConversationsChartProps) {
  const { t, i18n } = useTranslation("dashboard");
  const locale = i18n.language;
  return (
    <ChartFrame
      kind="area"
      data={series}
      xKey="date"
      xLabel={t("home.chart.date")}
      series={[
        { key: "conversations", label: t("home.chart.conversations") },
        ...(withHandoffs
          ? [{ key: "handedOff", label: t("home.metrics.handedOff") }]
          : []),
      ]}
      locale={locale}
      dir={i18n.dir(locale)}
      formatX={(value) => formatDay(String(value), locale)}
      summary={summary}
      emptyMessage={emptyMessage}
      integer
    />
  );
}
