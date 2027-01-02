import { cn } from "@workspace/ui";

import { ChartGuard } from "~/modules/analytics/components/chart-guard";
import {
  CHANNEL_LABELS,
  InfoNote,
  ShareRow,
  SHARES,
} from "~/modules/analytics/components/insight-parts";
import { TrendChart } from "~/modules/analytics/components/trend-chart";
import { isWeekly } from "~/modules/analytics/lib/weeks";
import { formatDay } from "~/modules/overview/lib/format";

import type { Overview, T } from "~/modules/overview/components/overview-parts";
import type { OverviewPeriod } from "~/modules/overview/lib/format";

export const CARD = "bg-card flex min-w-0 flex-col gap-4 rounded-xl border p-4";
export const TREND_GRID = "grid gap-4 md:gap-6 lg:grid-cols-3";

/** Conversations per day, and beside them where they came from. */
export function TrendSection({
  t,
  overview,
  locale,
  period,
}: {
  t: T;
  overview: Overview;
  locale: string;
  period: OverviewPeriod;
}) {
  const { channels, series, totals } = overview;
  const first = series[0]?.date;
  const last = series.at(-1)?.date;
  const weekly = isWeekly(series);
  const hasChannels = totals.conversations > 0;
  return (
    <div className={TREND_GRID}>
      <section
        aria-labelledby="analytics-trend-title"
        data-testid="analytics-trend"
        className={cn(
          CARD,
          "md:p-5",
          hasChannels ? "lg:col-span-2" : "lg:col-span-3",
        )}
      >
        <div className="flex items-center gap-1">
          <h2
            id="analytics-trend-title"
            className="font-heading text-base font-semibold"
          >
            {t(weekly ? "analytics.chart.titleWeeks" : "analytics.chart.title")}
          </h2>
          <InfoNote
            label={t("analytics.chart.howCounted")}
            className="md:-my-1"
          >
            {weekly ? <p>{t("analytics.chart.weekNote")}</p> : null}
            <p>{t("analytics.chart.dayNote")}</p>
          </InfoNote>
        </div>
        <ChartGuard>
          <TrendChart
            series={series}
            withHandoffs={totals.handedOff > 0}
            summary={
              first && last
                ? t("analytics.chart.range", {
                    from: formatDay(first, locale, "long"),
                    to: formatDay(last, locale, "long"),
                  })
                : null
            }
            emptyMessage={t("analytics.chart.empty", {
              period: t(`home.period.${period}`),
            })}
          />
        </ChartGuard>
      </section>
      {hasChannels ? (
        <section
          aria-labelledby="analytics-channels-title"
          className={cn(CARD, "md:p-5")}
        >
          <h2
            id="analytics-channels-title"
            className="font-heading text-base font-semibold"
          >
            {t("analytics.channels.title")}
          </h2>
          <ul className={SHARES} data-testid="analytics-channels">
            {channels.map((row) => (
              <li key={row.channel} data-channel={row.channel}>
                <ShareRow
                  label={t(CHANNEL_LABELS[row.channel])}
                  value={row.conversations}
                  total={totals.conversations}
                  locale={locale}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
