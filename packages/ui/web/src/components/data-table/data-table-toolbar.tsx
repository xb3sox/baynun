"use client";

import * as React from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { DateRangePicker } from "#components/date-range-picker";
import { AppliedFilters, FilterMenu } from "#components/filter-menu";
import { Icons } from "#components/icons";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "#components/input-group";

import {
  filterText,
  fromIsoDay,
  toDayRange,
  toText,
} from "./data-table-filters";
import { DataTableRangeFilter } from "./data-table-range-filter";
import { DataTableViewOptions } from "./data-table-view-options";

import type { AppliedFilter, FilterValue } from "#components/filter-menu";
import type { DataTableFeatures } from "./data-table-features";
import type { Column, ReactTable, RowData } from "@tanstack/react-table";

interface DataTableToolbarProps<
  TData extends RowData,
> extends React.ComponentProps<"div"> {
  table: ReactTable<DataTableFeatures, TData>;
}

const isPicker = (variant?: string) =>
  variant === "select" || variant === "multiSelect";

/** Search, one Filter button and what it filters now, built from the columns. */
export function DataTableToolbar<TData extends RowData>({
  table,
  children,
  className,
  ...props
}: DataTableToolbarProps<TData>) {
  "use no memo";

  const { t, i18n } = useTranslation("common");
  const columns = table
    .getAllColumns()
    .filter((column) => column.getCanFilter() && column.columnDef.meta);
  const search = columns.find(
    (column) => column.columnDef.meta?.variant === "text",
  );
  const pickers = columns.filter((column) =>
    isPicker(column.columnDef.meta?.variant),
  );
  const spans = columns.filter((column) => {
    const variant = column.columnDef.meta?.variant;
    return variant === "range" || variant === "dateRange";
  });

  const value: FilterValue = Object.fromEntries(
    pickers.flatMap((column) => {
      const picked = column.getFilterValue();
      return Array.isArray(picked) && picked.length > 0
        ? [[column.id, picked.map(String)]]
        : [];
    }),
  );
  const activeSpans = spans.filter(
    (column) => column.getFilterValue() !== undefined,
  );
  const clear = () => {
    for (const column of [...pickers, ...activeSpans]) {
      column.setFilterValue(undefined);
    }
  };

  const applied: AppliedFilter[] = [
    ...pickers.flatMap((column) =>
      (value[column.id] ?? []).map((picked) => ({
        key: `${column.id}:${picked}`,
        label: `${nameOf(column)}: ${
          column.columnDef.meta?.options?.find(
            (option) => option.value === picked,
          )?.label ?? picked
        }`,
        onRemove: () => {
          const left = value[column.id]?.filter((item) => item !== picked);
          column.setFilterValue(left?.length ? left : undefined);
        },
      })),
    ),
    ...activeSpans.map((column) => ({
      key: column.id,
      label: `${nameOf(column)}: ${filterText(
        column.getFilterValue(),
        column.columnDef.meta?.variant,
        i18n.language,
      )}`,
      onRemove: () => column.setFilterValue(undefined),
    })),
  ];

  return (
    <div className={cn("flex w-full flex-col gap-3", className)} {...props}>
      <div className="flex w-full flex-wrap items-center gap-2">
        {search ? (
          <InputGroup className="min-h-11 w-auto min-w-0 flex-1 md:min-h-9 md:max-w-80">
            <InputGroupAddon>
              <Icons.Search aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              className="min-w-0"
              aria-label={t("search")}
              placeholder={search.columnDef.meta?.placeholder ?? t("search")}
              value={toText(search.getFilterValue())}
              onChange={(event) =>
                search.setFilterValue(event.target.value || undefined)
              }
            />
          </InputGroup>
        ) : null}
        {/* Filter ends the line, so its menu opens over the last columns. On a
            phone it stands beside the search. */}
        <div className="ms-auto flex items-center gap-2 max-md:contents max-md:*:order-last">
          {children}
          <DataTableViewOptions table={table} />
        </div>
        {pickers.length + spans.length > 0 ? (
          <FilterMenu
            groups={pickers.map((column) => ({
              key: column.id,
              label: nameOf(column),
              options: column.columnDef.meta?.options ?? [],
              multiple: column.columnDef.meta?.variant === "multiSelect",
              anyLabel: t("ui.any"),
              emptyText: t("noResults"),
            }))}
            value={value}
            onChange={(next) => {
              for (const column of pickers) {
                if (next[column.id] !== value[column.id]) {
                  column.setFilterValue(next[column.id]);
                }
              }
            }}
            label={t("filter")}
            clearLabel={t("ui.clearAll")}
            doneLabel={t("ui.showResults")}
            extraCount={activeSpans.length}
            onClear={clear}
          >
            {spans.map((column) => (
              <SpanField key={column.id} column={column} />
            ))}
          </FilterMenu>
        ) : null}
      </div>
      <AppliedFilters
        filters={applied}
        removeLabel={(label) => t("ui.removeFilter", { label })}
        clearLabel={t("ui.clearAll")}
        onClear={clear}
      />
    </div>
  );
}

const nameOf = <TData extends RowData>(
  column: Column<DataTableFeatures, TData>,
) => column.columnDef.meta?.label ?? column.id;

function SpanField<TData extends RowData>({
  column,
}: {
  column: Column<DataTableFeatures, TData>;
}) {
  "use no memo";

  const { t, i18n } = useTranslation("common");
  const label = nameOf(column);
  if (column.columnDef.meta?.variant === "range") {
    return <DataTableRangeFilter column={column} label={label} />;
  }
  return (
    <div>
      <div className="text-muted-foreground mb-1 text-xs font-medium">
        {label}
      </div>
      <DateRangePicker
        {...toDayRange(column.getFilterValue())}
        onChange={({ from, to }) =>
          column.setFilterValue(
            from || to ? [fromIsoDay(from), fromIsoDay(to)] : undefined,
          )
        }
        locale={i18n.language}
        placeholder={t("ui.anyDate")}
        label={label}
        clearLabel={t("clear")}
        className="w-full"
      />
    </div>
  );
}
