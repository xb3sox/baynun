"use client";

import { FlexRender } from "@tanstack/react-table";

import type { Row, RowData } from "@tanstack/react-table";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

/** How a table's columns become one phone row. */
export interface PhoneRow {
  /** The column with a line of its own under the title: an email, a slug. */
  readonly line?: string;
  /** Columns whose value says what it is without its name. */
  readonly plain?: readonly string[];
  /** Columns a phone leaves to the record's own page. */
  readonly phoneHidden?: readonly string[];
}

/**
 * One table row on a phone, always built the same way so a list can be
 * scanned: the first column with the "..." beside it, one long value, then
 * the short ones on one line, all starting where the name does.
 */
export function RowCard<TData extends RowData>({
  row,
  line,
  plain = [],
  phoneHidden = [],
}: PhoneRow & { row: Row<DataTableFeatures, TData> }) {
  "use no memo";

  const [title, ...rest] = row.getVisibleCells();
  const actions = rest.find((cell) => cell.column.id === "actions");
  const long = rest.find((cell) => cell.column.id === line);
  const facts = rest.filter(
    (cell) =>
      cell !== actions &&
      cell !== long &&
      !phoneHidden.includes(cell.column.id),
  );

  return (
    <div className="has-[a]:hover:bg-muted/50 relative flex flex-col gap-0.5 px-4 py-2.5 text-sm has-data-[slot=row-picture]:[&>dl]:ps-11">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          {title ? <FlexRender cell={title} /> : null}
        </div>
        {actions ? (
          // The button is taller than the name: it takes no extra room.
          <div className="relative z-1 -my-2 -me-2 shrink-0">
            <FlexRender cell={actions} />
          </div>
        ) : null}
      </div>
      <dl className="text-muted-foreground flex flex-wrap gap-x-1.5 gap-y-0.5 text-[0.8125rem] leading-5">
        {long ? (
          <div className="min-w-0 basis-full">
            <dt className="sr-only">
              {long.column.columnDef.meta?.label ?? long.column.id}
            </dt>
            <dd className="text-foreground truncate *:max-w-full *:truncate">
              <FlexRender cell={long} />
            </dd>
          </div>
        ) : null}
        {facts.map((cell, index) => (
          <div key={cell.id} className="flex min-w-0 gap-1">
            {index > 0 ? (
              <span aria-hidden className="me-0.5">
                ·
              </span>
            ) : null}
            <dt className={plain.includes(cell.column.id) ? "sr-only" : ""}>
              {cell.column.columnDef.meta?.label ?? cell.column.id}:
            </dt>
            <dd className="min-w-0 wrap-anywhere">
              <FlexRender cell={cell} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
