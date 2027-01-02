"use client";

import { useTranslation } from "@workspace/i18n";
import { DataTable } from "@workspace/ui-web/data-table/data-table";
import { DataTableToolbar } from "@workspace/ui-web/data-table/data-table-toolbar";
import { TableSkeleton } from "@workspace/ui-web/table-skeleton";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { SectionHead } from "./list-card";
import { FIT_COLUMNS } from "./name-cell";
import { RowCard } from "./row-card";

import type { PhoneRow } from "./row-card";
import type { ReactTable, RowData } from "@tanstack/react-table";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

/** A search, a filter and a pager only once a list is longer than this. */
const SHORT = 10;

interface Loading {
  isLoading: boolean;
  isError: boolean;
  data?: { total?: number };
  refetch: () => unknown;
}

/** One list on a user's or a workspace's page. */
export function RelatedTable<TData extends RowData>({
  id,
  title,
  isTitleHidden = false,
  table,
  query,
  emptyText,
  columns,
  line,
  plain,
  phoneHidden,
}: PhoneRow & {
  id?: string;
  title: string;
  /** When the open tab already says it. */
  isTitleHidden?: boolean;
  table: ReactTable<DataTableFeatures, TData>;
  query: Loading;
  emptyText: string;
  /** How many the table has, for the shape while it loads. */
  columns: number;
}) {
  "use no memo";

  const { t } = useTranslation(["common", "admin"]);
  const isFiltered = table.state.columnFilters.length > 0;
  const isShort = !isFiltered && (query.data?.total ?? 0) <= SHORT;
  const hasToolbar = !query.isLoading && Boolean(query.data) && !isShort;
  const { pageIndex, pageSize } = table.state.pagination;
  const shown = table.getRowModel().rows.length;
  const range =
    shown > 0
      ? t("admin:list.range", {
          start: pageIndex * pageSize + 1,
          end: pageIndex * pageSize + shown,
          total: query.data?.total ?? shown,
        })
      : null;
  const hasSearch = table
    .getAllColumns()
    .some((column) => column.columnDef.meta?.variant === "text");

  // Where the title or a search would stand, instead of an empty line.
  const isRangeOnTop = isTitleHidden && !hasSearch && hasToolbar;

  return (
    <section id={id} className="flex w-full scroll-mt-24 flex-col gap-3">
      {isTitleHidden ? <h2 className="sr-only">{title}</h2> : null}
      {/* Without a search the title and the buttons share one row. */}
      <div
        className={
          hasSearch
            ? "flex flex-col gap-3 empty:hidden"
            : "grid *:col-start-1 *:row-start-1 empty:hidden"
        }
      >
        {isTitleHidden ? (
          isRangeOnTop && (
            <p className="text-muted-foreground flex h-9 items-center self-start text-sm max-md:h-11">
              {range}
            </p>
          )
        ) : (
          <SectionHead className="self-start">{title}</SectionHead>
        )}
        {hasToolbar ? (
          <DataTableToolbar
            table={table}
            className="max-md:[&>div:first-child]:justify-end"
          />
        ) : null}
      </div>
      {query.isLoading ? (
        <div className="bg-card overflow-hidden rounded-xl border">
          <TableSkeleton rows={3} columns={columns} label={t("loading")} />
        </div>
      ) : query.isError && !query.data ? (
        <LoadErrorRow
          title={t("admin:list.loadErrorNamed", { name: title })}
          retryLabel={t("tryAgain")}
          onRetry={() => query.refetch()}
        />
      ) : (
        <DataTable
          table={table}
          className={FIT_COLUMNS}
          summary={isRangeOnTop ? null : range}
          hidePagination={isShort}
          renderRowCard={(row) => (
            <RowCard {...{ row, line, plain, phoneHidden }} />
          )}
          emptyState={
            <p className="bg-card text-muted-foreground rounded-xl border px-4 py-3 text-sm">
              {emptyText}
            </p>
          }
        />
      )}
    </section>
  );
}
