"use client";

import { pickBy } from "@workspace/shared/utils";
import { DataTable } from "@workspace/ui-web/data-table/data-table";
import { DataTableSkeleton } from "@workspace/ui-web/data-table/data-table-skeleton";
import { DataTableToolbar } from "@workspace/ui-web/data-table/data-table-toolbar";

import { useDataTable } from "~/modules/common/hooks/use-data-table";
import { organization } from "~/modules/organization/lib/api";
import { isCompactTable } from "~/modules/organization/lib/compact-table";

import { useColumns } from "./columns";

interface MembersDataTableProps {
  readonly organizationId: string;
}

export const MembersDataTable = ({ organizationId }: MembersDataTableProps) => {
  const columns = useColumns();
  const { table, query } = useDataTable({
    persistance: "local",
    columns,
    initialState: {
      sorting: [
        {
          id: "user.name",
          desc: false,
        },
      ],
      columnVisibility: {
        q: false,
      },
    },
    enableRowSelection: false,
    query: ({ page, perPage, sorting, filters }) =>
      organization.queries.members.getAll({
        id: organizationId,
        page: page.toString(),
        perPage: perPage.toString(),
        sort: JSON.stringify(sorting),
        ...pickBy(filters, Boolean),
      }),
  });

  if (query.isLoading) {
    return (
      <DataTableSkeleton
        columnCount={5}
        filterCount={3}
        cellWidths={["20rem", "10rem", "7rem", "4rem", "2.5rem"]}
        shrinkZero
      />
    );
  }

  // A small team reads as a plain list: no filters, no pager (#292). Not
  // while a filter is set or the previous (filtered) result is still shown,
  // so clearing a search never unmounts the toolbar mid-typing.
  const isCompact = isCompactTable({
    total: query.data?.total,
    isFiltered: table.state.columnFilters.length > 0,
    isPlaceholderData: query.isPlaceholderData,
    pageIndex: table.state.pagination.pageIndex,
  });

  return (
    <div className="flex w-full flex-col gap-2">
      {isCompact ? null : <DataTableToolbar table={table} />}
      <DataTable table={table} hidePagination={isCompact} />
    </div>
  );
};
