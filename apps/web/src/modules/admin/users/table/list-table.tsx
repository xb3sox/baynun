"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { useBreakpoint } from "@workspace/ui-web";
import { Button } from "@workspace/ui-web/button";
import { DataTable } from "@workspace/ui-web/data-table/data-table";
import { DataTableToolbar } from "@workspace/ui-web/data-table/data-table-toolbar";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

import { FIT_COLUMNS } from "./name-cell";
import { RowCard } from "./row-card";
import { SortMenu } from "./sort-menu";

import type { PhoneRow } from "./row-card";
import type { ReactTable, RowData } from "@tanstack/react-table";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

/** The table of an admin list page, whose search and filters live in the URL. */
export function ListTable<TData extends RowData>({
  table,
  total,
  emptyText,
  icon,
  line,
  plain,
  phoneHidden,
}: PhoneRow & {
  table: ReactTable<DataTableFeatures, TData>;
  total: number;
  /** Nothing exists yet. */
  emptyText: string;
  icon: React.ReactNode;
}) {
  "use no memo";

  const { t } = useTranslation("admin");
  const { pageIndex, pageSize } = table.state.pagination;
  const { rows } = table.getRowModel();
  const isFiltered = table.state.columnFilters.length > 0;

  const pageEmpty = (
    <EmptyState icon={icon} title={t("list.pageEmpty")}>
      <Button variant="outline" onClick={() => table.setPageIndex(0)}>
        {t("list.firstPage")}
      </Button>
    </EmptyState>
  );
  const clear = () => {
    for (const filter of table.state.columnFilters) {
      table.getColumn(filter.id)?.setFilterValue(undefined);
    }
  };

  return (
    <div className="flex w-full flex-col gap-3">
      {rows.length > 0 || isFiltered ? (
        <DataTableToolbar table={table}>
          <PhoneSort table={table} />
        </DataTableToolbar>
      ) : null}
      <DataTable
        table={table}
        className={cn("[&_tbody_tr]:relative", FIT_COLUMNS)}
        renderRowCard={(row) => (
          <RowCard {...{ row, line, plain, phoneHidden }} />
        )}
        summary={t("list.range", {
          start: pageIndex * pageSize + 1,
          end: pageIndex * pageSize + rows.length,
          total,
        })}
        emptyState={
          pageIndex > 0 ? (
            pageEmpty
          ) : (
            <EmptyState icon={icon} title={emptyText} />
          )
        }
        filteredEmptyState={
          pageIndex > 0 ? (
            pageEmpty
          ) : (
            <EmptyState icon={<Icons.Search />} title={t("list.noMatches")}>
              <Button variant="outline" onClick={clear}>
                {t("list.clearFilters")}
              </Button>
            </EmptyState>
          )
        }
      />
    </div>
  );
}

/** A phone has no column titles to tap, so sorting gets a button of its own. */
function PhoneSort<TData extends RowData>({
  table,
}: {
  table: ReactTable<DataTableFeatures, TData>;
}) {
  "use no memo";

  const isPhone = useBreakpoint("md", "max");
  if (!isPhone) return null;

  return (
    <SortMenu
      items={table.getAllColumns().flatMap((column) =>
        column.getCanSort() && column.columnDef.meta?.label
          ? [
              {
                id: column.id,
                label: column.columnDef.meta.label,
                sorted: column.getIsSorted(),
                onSelect: () =>
                  column.toggleSorting(column.getIsSorted() === "asc"),
              },
            ]
          : [],
      )}
    />
  );
}
