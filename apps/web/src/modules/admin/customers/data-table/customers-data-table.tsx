"use client";

import { use } from "react";

import { useTranslation } from "@workspace/i18n";
import { DataTable } from "@workspace/ui-web/data-table/data-table";
import { DataTableToolbar } from "@workspace/ui-web/data-table/data-table-toolbar";

import { useDataTable } from "~/modules/common/hooks/use-data-table";

import { useColumns } from "./columns";

import type { GetCustomersResponse } from "@workspace/api/schema";

interface CustomersDataTableProps {
  readonly promise: Promise<Awaited<GetCustomersResponse>>;
  readonly perPage: number;
}

export const CustomersDataTable = ({
  promise,
  perPage,
}: CustomersDataTableProps) => {
  const { t } = useTranslation("admin");
  const { data, total, max, options } = use(promise);
  const columns = useColumns({ max, options });

  const { table } = useDataTable({
    persistance: "searchParams",
    data,
    columns,
    pageCount: Math.ceil(total / perPage),
    initialState: {
      sorting: [
        {
          id: "name",
          desc: false,
        },
      ],
      columnVisibility: {
        q: false,
      },
    },
    shallow: false,
    clearOnDefault: true,
    enableRowSelection: false,
  });

  return (
    <div className="flex w-full flex-col gap-2">
      <DataTableToolbar table={table} />
      <p className="text-muted-foreground text-sm" role="status">
        {total === 0
          ? t("directory.empty")
          : t("directory.customers", {
              total,
              start: data.length
                ? table.state.pagination.pageIndex * perPage + 1
                : 0,
              end: table.state.pagination.pageIndex * perPage + data.length,
            })}
      </p>
      <DataTable table={table} />
    </div>
  );
};
