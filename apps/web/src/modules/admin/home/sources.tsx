"use client";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";

export interface SourceRow {
  id: string;
  label: string;
  /** A tag from a link, not a translated answer. */
  isCode: boolean;
  values: string[];
}

export interface SourceSplit {
  id: string;
  title: string;
  rows: SourceRow[];
}

/** Where signups came from, one grouping at a time. */
export function Sources({
  label,
  keyLabel,
  emptyLabel,
  columns,
  splits,
}: {
  label: string;
  keyLabel: string;
  emptyLabel: string;
  columns: string[];
  splits: SourceSplit[];
}) {
  return (
    <Tabs defaultValue={splits[0]?.id}>
      <TabsList
        variant="line"
        aria-label={label}
        className="w-full justify-start overflow-x-auto overflow-y-hidden"
      >
        {splits.map((split) => (
          <TabsTrigger
            key={split.id}
            value={split.id}
            // Its underline lies on the row's own line.
            className="group-data-[variant=line]/tabs-list:h-full group-data-[variant=line]/tabs-list:hover:bg-transparent"
          >
            {split.title}
          </TabsTrigger>
        ))}
      </TabsList>
      {splits.map((split) => (
        <TabsContent key={split.id} value={split.id}>
          {split.rows.length === 0 ? (
            <p className="text-muted-foreground py-3">{emptyLabel}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="ps-0">{keyLabel}</TableHead>
                  {columns.map((column, index) => (
                    <TableHead
                      key={column}
                      className={
                        index === 0
                          ? "w-28 pe-0 text-end whitespace-normal sm:pe-2"
                          : "w-24 text-end whitespace-normal max-sm:hidden"
                      }
                    >
                      {column}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {split.rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="ps-0 whitespace-normal">
                      {row.isCode ? (
                        <bdi dir="ltr" className="wrap-anywhere">
                          {row.label}
                        </bdi>
                      ) : (
                        row.label
                      )}
                      <span className="text-muted-foreground block text-xs sm:hidden">
                        {columns
                          .slice(1)
                          .map(
                            (column, index) =>
                              `${column} ${row.values[index + 1] ?? ""}`,
                          )
                          .join(" · ")}
                      </span>
                    </TableCell>
                    {row.values.map((value, index) => (
                      <TableCell
                        key={columns[index]}
                        className={
                          index === 0
                            ? "pe-0 text-end tabular-nums sm:pe-2"
                            : "text-end tabular-nums max-sm:hidden"
                        }
                      >
                        {value}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </TabsContent>
      ))}
    </Tabs>
  );
}
