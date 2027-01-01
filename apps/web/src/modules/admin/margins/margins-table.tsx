"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import { StatusDot } from "@workspace/ui-web/status-dot";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

import { SortMenu } from "../users/table/sort-menu";

const AMOUNTS = [
  "revenueUsd",
  "aiCostUsd",
  "whatsappFeesUsd",
  "grossMarginUsd",
] as const;

/** What can sort, and the end that matters first: most cost, worst margin. */
const FIRST = {
  aiCostUsd: "desc",
  grossMarginUsd: "asc",
  marginPercent: "asc",
} as const;

type SortKey = keyof typeof FIRST;
const SORT_KEYS = ["aiCostUsd", "grossMarginUsd", "marginPercent"] as const;

const ARIA_SORT = { asc: "ascending", desc: "descending" } as const;

interface MarginRow {
  id: string;
  name: string;
  aiCostUsd: number;
  whatsappFeesUsd: number;
  grossMarginUsd: number;
  /** As people read them. */
  amounts: Record<(typeof AMOUNTS)[number], string>;
  messages: string | null;
  margin: string;
  hasRevenue: boolean;
  isBelow: boolean;
}

/** One workspace a row. Rows arrive worst margin first, no revenue on top. */
export function MarginsTable({
  caption,
  rows,
}: {
  caption: string;
  rows: MarginRow[];
}) {
  const { t } = useTranslation("admin");
  const [sort, setSort] = useState<{ key: SortKey; order: "asc" | "desc" }>({
    key: "marginPercent",
    order: "asc",
  });

  const { key } = sort;
  // Equal amounts keep the order they came in, whichever way they are sorted.
  const sign = sort.order === "asc" ? 1 : -1;
  const sorted =
    key !== "marginPercent"
      ? rows.toSorted((a, b) => sign * (a[key] - b[key]))
      : sign === 1
        ? rows
        : rows.toReversed();
  const sortedBy = (column: SortKey) => column === key && sort.order;
  const toggle = (column: SortKey) =>
    setSort({
      key: column,
      order:
        column !== key ? FIRST[column] : sort.order === "asc" ? "desc" : "asc",
    });

  const label = (column: SortKey | (typeof AMOUNTS)[number]) =>
    t(`margins.columns.${column}`);

  return (
    <div className="@container w-full" data-testid="margins-table">
      <div className="bg-card overflow-hidden rounded-xl border @max-3xl:hidden">
        <Table>
          <TableCaption className="sr-only">{caption}</TableCaption>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-1/4">
                {t("margins.columns.workspace")}
              </TableHead>
              {[...AMOUNTS, "marginPercent" as const].map((column) =>
                column === "revenueUsd" || column === "whatsappFeesUsd" ? (
                  <TableHead key={column} className="text-end">
                    {label(column)}
                  </TableHead>
                ) : (
                  <SortHead
                    key={column}
                    title={label(column)}
                    sorted={sortedBy(column)}
                    onSort={() => toggle(column)}
                  />
                ),
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="whitespace-normal">
                  <Name row={row} />
                </TableCell>
                {AMOUNTS.map((column) => (
                  <TableCell key={column} className="text-end tabular-nums">
                    <bdi>{row.amounts[column]}</bdi>
                    {column === "whatsappFeesUsd" && row.messages && (
                      <span className="text-muted-foreground block text-xs">
                        {row.messages}
                      </span>
                    )}
                  </TableCell>
                ))}
                <TableCell className="text-end">
                  <span className="inline-flex flex-col items-end">
                    <bdi
                      className={cn(
                        "tabular-nums",
                        !row.hasRevenue && "text-muted-foreground",
                      )}
                    >
                      {row.margin}
                    </bdi>
                    {row.isBelow && <Below />}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* Six columns do not fit: two lines a workspace. */}
      <div className="flex flex-col gap-3 @3xl:hidden">
        <div className="flex items-center justify-between gap-3">
          <p className="text-muted-foreground text-sm">
            {t("margins.sortedBy", { column: label(key) })}
          </p>
          <SortMenu
            items={SORT_KEYS.map((column) => ({
              id: column,
              label: label(column),
              sorted: sortedBy(column),
              onSelect: () => toggle(column),
            }))}
          />
        </div>
        <ul
          aria-label={t("margins.header.title")}
          className="bg-card divide-border divide-y overflow-hidden rounded-xl border"
        >
          {sorted.map((row) => (
            <li
              key={row.id}
              className="hover:bg-muted/50 relative flex flex-col gap-0.5 px-4 py-2.5 text-sm"
            >
              <div className="flex items-baseline justify-between gap-4">
                <Name row={row} isWholeRow />
                <span className="shrink-0 font-medium tabular-nums">
                  <span className="text-muted-foreground me-1 text-[0.8125rem] font-normal @max-xs:sr-only">
                    {label("grossMarginUsd")}
                  </span>
                  <bdi>{row.amounts.grossMarginUsd}</bdi>
                </span>
              </div>
              <dl className="text-muted-foreground flex flex-wrap gap-x-3 text-[0.8125rem] leading-5 [&>div]:flex [&>div]:gap-1">
                <div>
                  <dt>{label("revenueUsd")}</dt>
                  <dd className="tabular-nums">
                    <bdi>{row.amounts.revenueUsd}</bdi>
                  </dd>
                </div>
                <div>
                  <dt>{label("aiCostUsd")}</dt>
                  <dd className="tabular-nums">
                    <bdi>{row.amounts.aiCostUsd}</bdi>
                  </dd>
                </div>
                {row.whatsappFeesUsd > 0 && (
                  <div>
                    <dt>{label("whatsappFeesUsd")}</dt>
                    <dd className="tabular-nums">
                      <bdi>{row.amounts.whatsappFeesUsd}</bdi>
                      {row.messages && ` (${row.messages})`}
                    </dd>
                  </div>
                )}
                {row.hasRevenue && (
                  <div>
                    <dt>{label("marginPercent")}</dt>
                    <dd className="tabular-nums">
                      <bdi>{row.margin}</bdi>
                    </dd>
                  </div>
                )}
              </dl>
              {row.isBelow && <Below />}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Name({ row, isWholeRow }: { row: MarginRow; isWholeRow?: boolean }) {
  return (
    <TurboLink
      href={pathsConfig.admin.organizations.organization(row.id)}
      className={cn(
        "min-w-0 font-medium wrap-anywhere",
        isWholeRow
          ? "focus-visible:after:outline-ring outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-solid"
          : "underline-offset-4 hover:underline",
      )}
    >
      <bdi>{row.name}</bdi>
    </TurboLink>
  );
}

function Below() {
  const { t } = useTranslation("admin");
  return (
    <StatusDot tone="warning" className="text-xs">
      {t("margins.belowThreshold")}
    </StatusDot>
  );
}

/** Looks and works like `DataTableColumnHeader`, for a table without one. */
function SortHead({
  title,
  sorted,
  onSort,
}: {
  title: string;
  sorted: "asc" | "desc" | false;
  onSort: () => void;
}) {
  const SortIcon =
    sorted === "asc"
      ? Icons.ChevronUp
      : sorted === "desc"
        ? Icons.ChevronDown
        : Icons.ChevronsUpDown;

  return (
    <TableHead
      className="text-end"
      aria-sort={sorted ? ARIA_SORT[sorted] : undefined}
    >
      <button
        type="button"
        onClick={onSort}
        className={cn(
          "hover:text-foreground focus-visible:outline-ring -mx-1.5 inline-flex h-8 cursor-pointer flex-row-reverse items-center gap-1 rounded-md px-1.5 transition-colors outline-none focus-visible:outline-2 focus-visible:outline-solid",
          sorted && "text-foreground",
        )}
      >
        {/* The arrow stands before the title, which ends where its numbers do. */}
        {title}
        <SortIcon
          aria-hidden
          className={cn("size-3.5", !sorted && "opacity-50")}
        />
      </button>
    </TableHead>
  );
}
