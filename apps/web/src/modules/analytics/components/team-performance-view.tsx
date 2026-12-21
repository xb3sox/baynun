import { redirect } from "next/navigation";

import { buttonVariants } from "@workspace/ui-web/button";
import { Card, CardContent, CardHeader } from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { AnalyticsTabs } from "~/modules/analytics/components/analytics-tabs";
import { RangeFilter } from "~/modules/analytics/components/range-filter";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { OverviewError } from "~/modules/overview/components/overview-parts";
import {
  formatCount,
  formatDay,
  formatDuration,
  formatShare,
  formatTimeZone,
} from "~/modules/overview/lib/format";

import type { InferResponseType } from "hono/client";
import type { T } from "~/modules/overview/components/overview-parts";

type Performance = InferResponseType<
  (typeof api.organizations)[":id"]["overview"]["performance"]["$get"],
  200
>;
type PerformanceRow = Performance["staff"][number];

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
  const [{ t, i18n }, result] = await Promise.all([
    getTranslation({ ns: "dashboard" }),
    loadPerformance(organizationId, from, to),
  ]);
  const locale = i18n.language;
  const paths = pathsConfig.dashboard.organization(slug);
  // A reversed, too long or malformed range in the address bar: back to
  // the default instead of an error whose Retry would keep it.
  if (!result.ok && result.invalidRange && (from || to)) {
    redirect(paths.analyticsTeam);
  }
  const report = result.ok ? result.report : null;
  const range = report?.range;

  const header = (
    <PageHeader
      title={t("analytics.heading")}
      description={t("analytics.team.description")}
      actions={
        range && (
          <>
            <RangeFilter
              key={`${range.from}:${range.to}`}
              path={paths.analyticsTeam}
              // The default range shows as "Last 30 days".
              from={from || to ? range.from : ""}
              to={from || to ? range.to : ""}
            />
            <a
              href={`/api/organizations/${encodeURIComponent(organizationId)}/overview/performance/export?${new URLSearchParams(
                { from: range.from, to: range.to },
              ).toString()}`}
              download
              data-testid="team-performance-export"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <Icons.Download aria-hidden />
              {t("analytics.export")}
            </a>
          </>
        )
      }
    >
      <AnalyticsTabs t={t} slug={slug} current="team" />
    </PageHeader>
  );

  if (!report || !range) {
    return (
      <div className="flex w-full flex-col gap-6">
        {header}
        <OverviewError
          title={t("analytics.team.error.title")}
          description={t("analytics.team.error.description")}
          retry={t("analytics.team.error.retry")}
          href={
            from && to
              ? `${paths.analyticsTeam}?${new URLSearchParams({ from, to }).toString()}`
              : paths.analyticsTeam
          }
        />
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-6" data-testid="team-performance">
      {header}
      <p className="text-muted-foreground text-sm">
        {t("analytics.team.rangeNote", {
          from: formatDay(range.from, locale, "long"),
          to: formatDay(range.to, locale, "long"),
          timeZone: formatTimeZone(range.timeZone, locale),
        })}
      </p>
      <p className="bg-muted rounded-lg p-3 text-sm">
        {t("analytics.team.coverage", {
          people: formatCount(report.staff.length, locale),
          reviews: formatCount(
            report.staff.reduce(
              (sum, row) => sum + row.csat.up + row.csat.down,
              0,
            ),
            locale,
          ),
        })}
      </p>
      <PerformanceTable
        t={t}
        locale={locale}
        testId="team-performance-staff"
        title={t("analytics.team.staff.title")}
        nameLabel={t("analytics.team.staff.name")}
        rows={report.staff}
      />
      <PerformanceTable
        t={t}
        locale={locale}
        testId="team-performance-teams"
        title={t("analytics.team.teams.title")}
        nameLabel={t("analytics.team.teams.name")}
        rows={report.teams}
        empty={t("analytics.team.teams.empty")}
      />
      <p className="text-muted-foreground max-w-prose text-xs">
        {t("analytics.team.definitions")}
      </p>
    </div>
  );
}

type PerformanceResult =
  | { ok: true; report: Performance }
  | { ok: false; invalidRange: boolean };

async function loadPerformance(
  organizationId: string,
  from: string | null,
  to: string | null,
): Promise<PerformanceResult> {
  try {
    const res = await api.organizations[":id"].overview.performance.$get({
      param: { id: organizationId },
      query: { ...(from ? { from } : {}), ...(to ? { to } : {}) },
    });
    if (res.ok) return { ok: true, report: await res.json() };
    return { ok: false, invalidRange: res.status === 422 };
  } catch {
    return { ok: false, invalidRange: false };
  }
}

function PerformanceTable({
  t,
  locale,
  testId,
  title,
  nameLabel,
  rows,
  empty,
}: {
  t: T;
  locale: string;
  testId: string;
  title: string;
  nameLabel: string;
  rows: PerformanceRow[];
  empty?: string;
}) {
  return (
    <Card className="min-w-0" data-testid={testId}>
      <CardHeader className="p-4 sm:p-5">
        <h2 className="font-heading font-semibold">{title}</h2>
      </CardHeader>
      <CardContent className="px-0 pb-2">
        {rows.length === 0 && empty ? (
          <p className="text-muted-foreground px-4 pb-3 text-sm sm:px-5">
            {empty}
          </p>
        ) : (
          // Fixed columns line both tables up; narrow screens scroll.
          <Table className="min-w-[44rem] table-fixed [&_th]:whitespace-normal">
            <caption className="sr-only">{title}</caption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" className="w-1/4 ps-4 sm:ps-5">
                  {nameLabel}
                </TableHead>
                <TableHead scope="col" className="text-end">
                  {t("analytics.team.columns.conversations")}
                </TableHead>
                <TableHead scope="col" className="text-end">
                  {t("analytics.team.columns.firstResponse")}
                </TableHead>
                <TableHead scope="col" className="text-end">
                  {t("analytics.team.columns.resolution")}
                </TableHead>
                <TableHead scope="col" className="pe-4 text-end sm:pe-5">
                  {t("analytics.team.columns.csat")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const ratings = row.csat.up + row.csat.down;
                return (
                  <TableRow key={row.id} data-row-id={row.id}>
                    <TableCell className="ps-4 font-medium break-words whitespace-normal sm:ps-5">
                      <bdi>{row.name}</bdi>
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {formatCount(row.conversations, locale)}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      <Timing
                        t={t}
                        locale={locale}
                        timing={row.firstResponse}
                      />
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      <Timing t={t} locale={locale} timing={row.resolution} />
                    </TableCell>
                    <TableCell className="pe-4 text-end tabular-nums sm:pe-5">
                      {ratings > 0 && ratings < 5 && (
                        <span className="text-muted-foreground block text-xs">
                          {t("analytics.team.smallSample")}
                        </span>
                      )}
                      {ratings > 0 ? (
                        <Stacked
                          value={formatShare(row.csat.up, ratings, locale)}
                          note={t("analytics.team.ratings", {
                            count: formatCount(ratings, locale),
                          })}
                        />
                      ) : (
                        <NoData t={t} />
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function Timing({
  t,
  locale,
  timing,
}: {
  t: T;
  locale: string;
  timing: PerformanceRow["firstResponse"];
}) {
  const average = formatDuration(timing.averageSeconds, locale);
  const median = formatDuration(timing.medianSeconds, locale);
  if (!average) return <NoData t={t} />;
  return (
    <Stacked
      value={average}
      note={median && t("analytics.team.median", { value: median })}
    />
  );
}

function Stacked({
  value,
  note,
}: {
  value: string | null;
  note: string | null;
}) {
  return (
    <span className="inline-flex flex-col items-end">
      <span>{value}</span>
      {note && <span className="text-muted-foreground text-xs">{note}</span>}
    </span>
  );
}

function NoData({ t }: { t: T }) {
  return (
    <>
      <span aria-hidden className="text-muted-foreground">
        –
      </span>
      <span className="sr-only">{t("analytics.team.none")}</span>
    </>
  );
}
