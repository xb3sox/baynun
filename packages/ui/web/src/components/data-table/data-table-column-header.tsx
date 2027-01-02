"use client";

import { cn } from "@workspace/ui";

import { Icons } from "#components/icons";

import type { DataTableFeatures } from "./data-table-features";
import type { Column, RowData } from "@tanstack/react-table";
import type * as React from "react";

interface DataTableColumnHeaderProps<
  TData extends RowData,
  TValue = unknown,
> extends React.ComponentProps<"button"> {
  column: Column<DataTableFeatures, TData, TValue>;
  title: string;
}

/**
 * A column title. One that sorts is a button: first up, then down, then as it
 * was. `DataTable` says the order to screen readers with `aria-sort`.
 */
export function DataTableColumnHeader<TData extends RowData, TValue = unknown>({
  column,
  title,
  className,
  ...props
}: DataTableColumnHeaderProps<TData, TValue>) {
  "use no memo";

  if (!column.getCanSort()) return <span className={className}>{title}</span>;

  const sorted = column.getIsSorted();
  const SortIcon =
    sorted === "asc"
      ? Icons.ChevronUp
      : sorted === "desc"
        ? Icons.ChevronDown
        : Icons.ChevronsUpDown;

  return (
    <button
      type="button"
      onClick={() => {
        if (sorted === "desc") column.clearSorting();
        else column.toggleSorting(sorted === "asc");
      }}
      className={cn(
        "hover:text-foreground focus-visible:outline-ring -mx-1.5 inline-flex h-8 cursor-pointer items-center gap-1 rounded-md px-1.5 transition-colors outline-none focus-visible:outline-2 focus-visible:outline-solid max-md:min-h-11",
        sorted && "text-foreground",
        className,
      )}
      {...props}
    >
      {title}
      <SortIcon
        aria-hidden
        className={cn("size-3.5", !sorted && "opacity-50")}
      />
    </button>
  );
}
