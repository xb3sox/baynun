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
  CHANNEL_LABELS,
  InfoNote,
  NoValue,
  Pane,
  PANE,
  PANES,
  Section,
  ShareList,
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
  "resolved",
  "lead",
  "booked",
  "escalated",
  "unresolved",
  "ongoing",
] as const;

const EXCLUSIONS = ["humanTookPart", "unhappy", "cameBack"] as const;

/**
 * Issue #607: the strict AI resolution rate of the period's analysed
 * conversations, how they ended, the resolved ones not counted (and why),
 * and the rate by channel or by agent. The channel filter is a URL and stays
 * when a channel has nothing, or there would be no way back.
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
  const isByAgent = report.byAgent.length > 1 && !channel;
  const breakdown = t(
    isByAgent
      ? "analytics.resolution.byAgent"
      : "analytics.resolution.byChannel",
  );
  return (
    <Section
      id="analytics-resolution"
      testId="analytics-resolution"
      title={t("analytics.resolution.title")}
      action={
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
      }
    >
      {totals.analyzed === 0 ? (
        <p className="text-muted-foreground bg-card rounded-xl border px-4 py-3 text-sm md:px-5">
          {t("analytics.resolution.empty")}
        </p>
      ) : (
        <div className={PANES}>
          <RatePane t={t} totals={totals} locale={locale} />
          <Pane title={t("analytics.resolution.outcomes.title")}>
            <ShareList
              items={OUTCOMES.map((key) => ({
                key,
                label: t(`analytics.resolution.outcomes.${key}`),
                value: totals.outcomes[key],
              }))}
              total={totals.analyzed}
              locale={locale}
            />
          </Pane>
          <Pane title={breakdown}>
            <RateTable
              t={t}
              locale={locale}
              caption={breakdown}
              rows={
                isByAgent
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
          </Pane>
        </div>
      )}
    </Section>
  );
}

/** The rate, what it is a share of, and the resolved ones left out of it. */
function RatePane({
  t,
  totals,
  locale,
}: {
  t: T;
  totals: ResolutionReport["totals"];
  locale: string;
}) {
  // Finished and past the return window: what the rate is over.
  const settled = totals.finished - totals.pending;
  const excluded = EXCLUSIONS.filter((key) => totals.excluded[key] > 0);
  return (
    <div className={PANE}>
      <div className="flex items-center gap-1">
        <h3 className="text-sm font-semibold">
          {t("analytics.resolution.rate")}
        </h3>
        <InfoNote
          label={t("analytics.resolution.howCounted")}
          className="-my-1"
        >
          <p>{t("analytics.resolution.description")}</p>
          <p>{t("analytics.resolution.window")}</p>
        </InfoNote>
      </div>
      <div className="flex flex-col gap-1">
        <p
          className="font-heading text-3xl font-semibold tracking-tight"
          data-testid="analytics-resolution-rate"
        >
          {formatShare(totals.aiResolved, settled, locale) ??
            t("home.metrics.noData")}
        </p>
        {settled > 0 ? (
          <p className="text-sm">
            {t("analytics.resolution.rateNote", {
              resolved: formatCount(totals.aiResolved, locale),
              settled: formatCount(settled, locale),
            })}
          </p>
        ) : null}
        {totals.pending > 0 ? (
          <p
            className="text-muted-foreground text-sm"
            data-testid="analytics-resolution-pending"
          >
            {t("analytics.resolution.pending", {
              n: formatCount(totals.pending, locale),
            })}
          </p>
        ) : null}
      </div>
      {excluded.length > 0 ? (
        <div className="flex flex-col gap-2 border-t pt-4 text-sm">
          <h4 className="font-medium">
            {t("analytics.resolution.excluded.title")}
          </h4>
          <ul className="text-muted-foreground flex flex-col gap-1.5">
            {excluded.map((key) => (
              <li
                key={key}
                className="flex items-baseline justify-between gap-4"
              >
                <span>{t(`analytics.resolution.excluded.${key}`)}</span>
                <span className="text-foreground font-medium tabular-nums">
                  {formatCount(totals.excluded[key], locale)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** Finished conversations and how many of them the AI resolved, a row each. */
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
    <Table className="-mt-2 [&_td]:h-10 [&_td]:px-0 [&_td:not(:first-child)]:ps-4 [&_th]:h-8 [&_th]:px-0 [&_th:not(:first-child)]:ps-4">
      <caption className="sr-only">{caption}</caption>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead scope="col" className="w-full">
            <span className="sr-only">{caption}</span>
          </TableHead>
          <TableHead scope="col" className="text-end">
            {t("analytics.resolution.columns.finished")}
          </TableHead>
          <TableHead scope="col" className="text-end">
            {t("analytics.resolution.columns.resolved")}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key} className="hover:bg-transparent">
            <TableCell className="max-w-0 wrap-anywhere whitespace-normal">
              <bdi>{row.label}</bdi>
            </TableCell>
            <TableCell className="text-end tabular-nums">
              {formatCount(row.finished, locale)}
            </TableCell>
            <TableCell className="text-end font-medium tabular-nums">
              {formatShare(
                row.aiResolved,
                row.finished - row.pending,
                locale,
              ) ?? <NoValue label={t("home.metrics.noData")} />}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
