import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { Button } from "#components/button";
import { Icons } from "#components/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#components/select";

import type { DataTableFeatures } from "./data-table-features";
import type { ReactTable, RowData } from "@tanstack/react-table";
import type * as React from "react";

interface DataTablePaginationProps<
  TData extends RowData,
> extends React.ComponentProps<"div"> {
  table: ReactTable<DataTableFeatures, TData>;
  pageSizeOptions?: number[];
  /** How many there are, at the start of the row. */
  summary?: React.ReactNode;
}

export function DataTablePagination<TData extends RowData>({
  table,
  pageSizeOptions = [10, 20, 30, 40, 50],
  summary,
  className,
  ...props
}: DataTablePaginationProps<TData>) {
  const { t } = useTranslation("common");

  const pageCount = table.getPageCount();
  const { pageIndex } = table.state.pagination;
  // Keep the size selector and a way back from a now-empty later page.
  const showNavigation = pageCount > 1 || pageCount < 0 || pageIndex > 0;
  return (
    <div
      className={cn(
        "text-muted-foreground flex w-full flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm",
        className,
      )}
      {...props}
    >
      {summary ? <p role="status">{summary}</p> : null}
      {table.options.enableRowSelection && (
        <div className="whitespace-nowrap">
          {t("rowsSelected", {
            selected: table.getFilteredSelectedRowModel().rows.length,
            total: table.getFilteredRowModel().rows.length,
          })}
        </div>
      )}
      <div className="ms-auto flex flex-wrap items-center justify-end gap-x-6 gap-y-3">
        <div className="flex items-center gap-2">
          <p className="whitespace-nowrap max-sm:sr-only">{t("rowsPerPage")}</p>
          <Select
            value={`${table.state.pagination.pageSize}`}
            onValueChange={(value) => {
              table.setPageSize(Number(value));
            }}
          >
            <SelectTrigger
              aria-label={t("rowsPerPage")}
              className="min-h-11 w-[4.5rem] sm:min-h-8 sm:[&[data-size]]:h-8"
            >
              <SelectValue placeholder={table.state.pagination.pageSize} />
            </SelectTrigger>
            <SelectContent side="top">
              {pageSizeOptions.map((pageSize) => (
                <SelectItem key={pageSize} value={`${pageSize}`}>
                  {pageSize}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {showNavigation && (
          <>
            <div role="status" className="tabular-nums">
              {t("pageOf", {
                page: pageIndex + 1,
                total: pageCount < 0 ? "…" : Math.max(1, pageCount),
              })}
            </div>
            <div className="flex items-center gap-2">
              <Button
                aria-label={t("first")}
                variant="outline"
                size="icon"
                className="hidden size-8 lg:flex"
                onClick={() => table.setPageIndex(0)}
                disabled={!table.getCanPreviousPage()}
              >
                <Icons.ChevronsLeft className="size-4 rtl:-scale-x-100" />
              </Button>
              <Button
                aria-label={t("previous")}
                variant="outline"
                size="icon"
                className="size-11 sm:size-8"
                onClick={() => table.previousPage()}
                disabled={!table.getCanPreviousPage()}
              >
                <Icons.ChevronLeft className="size-4 rtl:-scale-x-100" />
              </Button>
              <Button
                aria-label={t("next")}
                variant="outline"
                size="icon"
                className="size-11 sm:size-8"
                onClick={() => table.nextPage()}
                disabled={!table.getCanNextPage()}
              >
                <Icons.ChevronRight className="size-4 rtl:-scale-x-100" />
              </Button>
              <Button
                aria-label={t("last")}
                variant="outline"
                size="icon"
                className="hidden size-8 lg:flex"
                onClick={() => table.setPageIndex(pageCount - 1)}
                disabled={pageCount < 1 || !table.getCanNextPage()}
              >
                <Icons.ChevronsRight className="size-4 rtl:-scale-x-100" />
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
