"use client";

import * as React from "react";

import { useTranslation } from "@workspace/i18n";

import { Input } from "#components/input";

import { toNumberRange } from "./data-table-filters";

import type { DataTableFeatures } from "./data-table-features";
import type { Column, RowData } from "@tanstack/react-table";

/** "From" and "to" numbers. An empty end means the lowest or highest there is. */
export function DataTableRangeFilter<TData extends RowData>({
  column,
  label,
}: {
  column: Column<DataTableFeatures, TData>;
  label: string;
}) {
  "use no memo";

  const { t } = useTranslation("common");
  const id = React.useId();
  const [min, max] = column.columnDef.meta?.range ?? [0, 100];
  const picked = toNumberRange(column.getFilterValue());
  const ends = {
    from: picked && picked[0] !== min ? String(picked[0]) : "",
    to: picked && picked[1] !== max ? String(picked[1]) : "",
  };
  const change = (next: typeof ends) =>
    column.setFilterValue(
      next.from || next.to
        ? [next.from ? Number(next.from) : min, next.to ? Number(next.to) : max]
        : undefined,
    );

  return (
    <div role="group" aria-labelledby={id}>
      <div id={id} className="text-muted-foreground mb-1 text-xs font-medium">
        {label}
      </div>
      <div className="flex items-center gap-2">
        {(["from", "to"] as const).map((end) => (
          <Input
            key={end}
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            aria-label={t(end)}
            placeholder={t(end)}
            value={ends[end]}
            onChange={(event) => change({ ...ends, [end]: event.target.value })}
          />
        ))}
      </div>
    </div>
  );
}
