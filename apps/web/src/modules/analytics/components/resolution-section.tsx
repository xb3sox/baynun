import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { AgentFilter } from "~/modules/analytics/components/agent-filter";
import {
  BarList,
  CHANNEL_LABELS,
  InsightCard,
} from "~/modules/analytics/components/insight-parts";
import { RESOLUTION_CHANNELS } from "~/modules/analytics/lib/resolution";
import { formatCount, formatShare } from "~/modules/overview/lib/format";

import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/server";
import type { ResolutionChannel } from "~/modules/analytics/lib/resolution";
import type { T } from "~/modules/overview/components/overview-parts";

export type ResolutionReport = InferResponseType<
  (typeof api.organizations)[":id"]["overview"]["resolution"]["$get"],
  200
>;

const OUTCOMES = [
  { key: "resolved", bar: "bg-success" },
  { key: "lead", bar: "bg-chart-2" },
  { key: "booked", bar: "bg-chart-3" },
  { key: "escalated", bar: "bg-chart-4" },
  { key: "unresolved", bar: "bg-destructive" },
  { key: "ongoing", bar: "bg-muted-foreground" },
] as const;

const EXCLUSIONS = ["humanTookPart", "unhappy", "cameBack"] as const;

/**
 * Issue #607: the strict AI resolution rate of the period's analysed
 * conversations, how they ended, the resolved ones not counted (and why),
 * and the rate by channel and by agent. The channel filter is a URL.
 */
export function ResolutionSection({
  t,
  report,
  locale,
  channelHref,
}: {
  t: T;
  report: ResolutionReport;
  locale: string;
  channelHref: (channel: ResolutionChannel | null) => string;
}) {
  const { totals } = report;
  const channel = report.filter.channel;
  // Finished and past the return window: what the rate is over.
  const settled = totals.finished - totals.pending;
  const excludedTotal = EXCLUSIONS.reduce(
    (sum, key) => sum + totals.excluded[key],
    0,
  );
  return (
    <section
      aria-labelledby="analytics-resolution"
      className="flex flex-col gap-3"
      data-testid="analytics-resolution"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex max-w-2xl flex-col gap-1">
          <h2 id="analytics-resolution" className="font-heading font-semibold">
            {t("analytics.resolution.title")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t("analytics.resolution.description")}
          </p>
        </div>
        <AgentFilter
          label={t("analytics.resolution.channel")}
          value={channel ?? ""}
          testId="analytics-channel-filter"
          options={[
            {
              value: "",
              label: t("analytics.resolution.allChannels"),
              href: channelHref(null),
            },
            ...RESOLUTION_CHANNELS.map((value) => ({
              value,
              label: t(CHANNEL_LABELS[value]),
              href: channelHref(value),
            })),
          ]}
        />
      </div>
      {totals.analyzed === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("analytics.resolution.empty")}
        </p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <InsightCard title={t("analytics.resolution.rate")}>
            <div className="flex flex-col gap-2">
              <p
                className="font-heading text-3xl font-semibold tabular-nums"
                data-testid="analytics-resolution-rate"
              >
                {formatShare(totals.aiResolved, settled, locale) ??
                  t("home.metrics.noData")}
              </p>
              <p className="text-muted-foreground text-sm">
                {t("analytics.resolution.rateNote", {
                  resolved: formatCount(totals.aiResolved, locale),
                  settled: formatCount(settled, locale),
                })}
              </p>
              {totals.pending > 0 && (
                <p
                  className="text-muted-foreground text-sm"
                  data-testid="analytics-resolution-pending"
                >
                  {t("analytics.resolution.pending", {
                    n: formatCount(totals.pending, locale),
                  })}
                </p>
              )}
              <h4 className="mt-2 text-sm font-medium">
                {t("analytics.resolution.excluded.title")}
              </h4>
              {excludedTotal === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {t("analytics.resolution.excluded.none")}
                </p>
              ) : (
                <ul className="flex flex-col gap-1 text-sm">
                  {EXCLUSIONS.filter((key) => totals.excluded[key] > 0).map(
                    (key) => (
                      <li
                        key={key}
                        className="flex items-baseline justify-between gap-2"
                      >
                        <span>{t(`analytics.resolution.excluded.${key}`)}</span>
                        <span className="tabular-nums">
                          {formatCount(totals.excluded[key], locale)}
                        </span>
                      </li>
                    ),
                  )}
                </ul>
              )}
            </div>
          </InsightCard>
          <InsightCard title={t("analytics.resolution.outcomes.title")}>
            <BarList
              items={OUTCOMES.map((row) => ({
                key: row.key,
                label: t(`analytics.resolution.outcomes.${row.key}`),
                value: totals.outcomes[row.key],
                bar: row.bar,
              }))}
              total={totals.analyzed}
              locale={locale}
              t={t}
            />
          </InsightCard>
          <InsightCard
            title={t(
              report.byAgent.length > 1 && !channel
                ? "analytics.resolution.byAgent"
                : "analytics.resolution.byChannel",
            )}
          >
            <RateTable
              t={t}
              locale={locale}
              caption={t(
                report.byAgent.length > 1 && !channel
                  ? "analytics.resolution.byAgent"
                  : "analytics.resolution.byChannel",
              )}
              rows={
                report.byAgent.length > 1 && !channel
                  ? report.byAgent.map((row) => ({
                      key: row.agentId,
                      label: row.name,
                      ...row,
                    }))
                  : report.byChannel.map((row) => ({
                      key: row.channel,
                      label: t(CHANNEL_LABELS[row.channel]),
                      ...row,
                    }))
              }
            />
          </InsightCard>
        </div>
      )}
    </section>
  );
}

/** Finished conversations, AI resolutions and the rate, one row each. */
function RateTable({
  t,
  locale,
  caption,
  rows,
}: {
  t: T;
  locale: string;
  caption: string;
  rows: {
    key: string;
    label: string;
    finished: number;
    pending: number;
    aiResolved: number;
  }[];
}) {
  return (
    <Table>
      <caption className="sr-only">{caption}</caption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col" className="sr-only">
            {caption}
          </TableHead>
          <TableHead scope="col" className="text-end">
            {t("analytics.resolution.columns.finished")}
          </TableHead>
          <TableHead scope="col" className="text-end">
            {t("analytics.resolution.columns.rate")}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key}>
            <TableCell className="font-medium">
              <bdi>{row.label}</bdi>
            </TableCell>
            <TableCell className="text-end tabular-nums">
              {formatCount(row.finished, locale)}
            </TableCell>
            <TableCell className="text-end tabular-nums">
              {formatShare(
                row.aiResolved,
                row.finished - row.pending,
                locale,
              ) ?? "–"}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
