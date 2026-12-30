"use client";

import { FlexRender } from "@tanstack/react-table";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { useBreakpoint } from "@workspace/ui-web";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#components/table";

import { DataTablePagination } from "./data-table-pagination";

import type { DataTableFeatures } from "./data-table-features";
import type { ReactTable, Row, RowData } from "@tanstack/react-table";
import type * as React from "react";

const ARIA_SORT = { asc: "ascending", desc: "descending" } as const;

interface DataTableProps<
  TData extends RowData,
> extends React.ComponentProps<"div"> {
  table: ReactTable<DataTableFeatures, TData>;
  /** Hide the pager, e.g. when every row fits on one page. */
  hidePagination?: boolean;
  /** One row on a phone. Without it the table scrolls sideways there. */
  renderRowCard?: (row: Row<DataTableFeatures, TData>) => React.ReactNode;
  /** Shown instead of the table when there is nothing at all. */
  emptyState?: React.ReactNode;
  /** Shown when only the search or the filters leave nothing. */
  filteredEmptyState?: React.ReactNode;
  /** "1 to 10 of 42 users", beside the pager. */
  summary?: React.ReactNode;
}

export function DataTable<TData extends RowData>({
  table,
  hidePagination = false,
  renderRowCard,
  emptyState,
  filteredEmptyState,
  summary,
  children,
  className,
  ...props
}: DataTableProps<TData>) {
  "use no memo";

  const { t } = useTranslation("common");
  const isPhone = useBreakpoint("md", "max");
  const { rows } = table.getRowModel();
  const isFiltered = table.state.columnFilters.length > 0;
  const empty = isFiltered ? filteredEmptyState : emptyState;

  if (rows.length === 0 && empty) {
    return (
      <div className={cn("flex w-full flex-col gap-3", className)} {...props}>
        {children}
        {empty}
      </div>
    );
  }

  return (
    <div className={cn("flex w-full flex-col gap-3", className)} {...props}>
      {children}
      {renderRowCard && isPhone && rows.length > 0 ? (
        <ul className="bg-card divide-y overflow-hidden rounded-xl border">
          {rows.map((row) => (
            <li key={row.id}>{renderRowCard(row)}</li>
          ))}
        </ul>
      ) : (
        <div className="bg-card w-full overflow-hidden rounded-xl border">
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id} className="hover:bg-transparent">
                  {headerGroup.headers.map((header) => {
                    const sorted = header.column.getIsSorted();
                    return (
                      <TableHead
                        key={header.id}
                        colSpan={header.colSpan}
                        aria-sort={sorted ? ARIA_SORT[sorted] : undefined}
                      >
                        {header.isPlaceholder ? null : (
                          <FlexRender header={header} />
                        )}
                      </TableHead>
                    );
                  })}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {rows.length > 0 ? (
                rows.map((row) => (
                  <TableRow
                    key={row.id}
                    data-state={row.getIsSelected() && "selected"}
                  >
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id}>
                        <FlexRender cell={cell} />
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              ) : (
                <TableRow className="hover:bg-transparent">
                  <TableCell
                    colSpan={table.getAllColumns().length}
                    className="text-muted-foreground h-24 text-center"
                  >
                    {t("noResults")}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}
      {hidePagination ? null : (
        <DataTablePagination table={table} summary={summary} />
      )}
    </div>
  );
}
