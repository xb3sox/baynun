import { cn } from "@workspace/ui";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { NoValue } from "~/modules/analytics/components/insight-parts";
import {
  formatCount,
  formatDuration,
  formatShare,
} from "~/modules/overview/lib/format";

import type { InferResponseType } from "hono/client";
import type { ReactNode } from "react";
import type { api } from "~/lib/api/server";
import type { T } from "~/modules/overview/components/overview-parts";

export type Performance = InferResponseType<
  (typeof api.organizations)[":id"]["overview"]["performance"]["$get"],
  200
>;
type PerformanceRow = Performance["staff"][number];

/** Fewer ratings than this say little: the row says so. */
const ENOUGH_RATINGS = 5;

/** Both tables have the same columns, so their numbers stand in line. */
export const PERFORMANCE_COLUMNS = [
  "conversations",
  "firstResponse",
  "resolution",
  "csat",
] as const;

/**
 * One row per person or team. Below a desktop's width the same rows stand as
 * short lists, each number after its name; the roles keep it a table for a
 * screen reader there too.
 */
export function PerformanceTable({
  t,
  locale,
  title,
  nameLabel,
  rows,
}: {
  t: T;
  locale: string;
  title: string;
  nameLabel: string;
  rows: readonly PerformanceRow[];
}) {
  const label = {
    conversations: t("analytics.team.columns.conversations"),
    firstResponse: t("analytics.team.columns.firstResponse"),
    resolution: t("analytics.team.columns.resolution"),
    csat: t("analytics.team.columns.csat"),
  };
  return (
    <div className="bg-card overflow-hidden rounded-xl border">
      <Table role="table" className="table-fixed max-lg:block">
        <caption className="sr-only">{title}</caption>
        <TableHeader role="rowgroup" className="max-lg:sr-only">
          <TableRow role="row" className="hover:bg-transparent">
            <TableHead role="columnheader" scope="col" className="w-1/3">
              {nameLabel}
            </TableHead>
            {PERFORMANCE_COLUMNS.map((key) => (
              <TableHead
                key={key}
                role="columnheader"
                scope="col"
                className="text-end"
              >
                {label[key]}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody role="rowgroup" className="max-lg:block">
          {rows.map((row) => (
            <TableRow
              key={row.id}
              role="row"
              data-row-id={row.id}
              className="hover:bg-transparent max-lg:flex max-lg:flex-col max-lg:gap-1.5 max-lg:px-4 max-lg:py-3"
            >
              <TableCell
                role="rowheader"
                className="font-medium wrap-anywhere whitespace-normal max-lg:h-auto max-lg:p-0"
              >
                <bdi>{row.name}</bdi>
              </TableCell>
              <NumberCell label={label.conversations}>
                <Stacked value={formatCount(row.conversations, locale)} />
              </NumberCell>
              <NumberCell
                label={label.firstResponse}
                isEmpty={row.firstResponse.averageSeconds === null}
              >
                <Timing t={t} locale={locale} timing={row.firstResponse} />
              </NumberCell>
              <NumberCell
                label={label.resolution}
                isEmpty={row.resolution.averageSeconds === null}
              >
                <Timing t={t} locale={locale} timing={row.resolution} />
              </NumberCell>
              <NumberCell
                label={label.csat}
                isEmpty={row.csat.up + row.csat.down === 0}
              >
                <Satisfaction t={t} locale={locale} csat={row.csat} />
              </NumberCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * The column's name stands before the number where the columns are gone. A
 * line with only a dash is not drawn there, but still read out.
 */
function NumberCell({
  label,
  isEmpty,
  children,
}: {
  label: string;
  isEmpty?: boolean;
  children: ReactNode;
}) {
  return (
    <TableCell
      role="cell"
      className={cn(
        "text-end tabular-nums",
        isEmpty
          ? "max-lg:sr-only"
          : "max-lg:flex max-lg:h-auto max-lg:flex-wrap max-lg:items-baseline max-lg:justify-between max-lg:gap-x-4 max-lg:p-0",
      )}
    >
      <span aria-hidden className="text-muted-foreground lg:hidden">
        {label}
      </span>
      {children}
    </TableCell>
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
  if (!average) return <NoValue label={t("analytics.team.none")} />;
  return (
    <Stacked
      value={average}
      // One conversation, or all alike: the same number twice says nothing.
      note={
        median && median !== average
          ? t("analytics.team.median", { value: median })
          : null
      }
    />
  );
}

function Satisfaction({
  t,
  locale,
  csat,
}: {
  t: T;
  locale: string;
  csat: PerformanceRow["csat"];
}) {
  const ratings = csat.up + csat.down;
  const share = formatShare(csat.up, ratings, locale);
  if (!share) return <NoValue label={t("analytics.team.none")} />;
  return (
    <Stacked
      value={share}
      note={t(
        ratings < ENOUGH_RATINGS
          ? "analytics.team.fewRatings"
          : "analytics.team.ratings",
        { count: formatCount(ratings, locale) },
      )}
    />
  );
}

/** A number and the small line below it. */
function Stacked({ value, note }: { value: string; note?: string | null }) {
  return (
    <span className="ms-auto inline-flex flex-col items-end">
      <span className="font-medium">{value}</span>
      {note ? (
        <span className="text-muted-foreground text-xs">{note}</span>
      ) : null}
    </span>
  );
}
