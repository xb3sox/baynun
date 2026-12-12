"use client";

import { InvitationStatus } from "@workspace/auth";
import { pickBy } from "@workspace/shared/utils";
import { DataTable } from "@workspace/ui-web/data-table/data-table";
import { DataTableSkeleton } from "@workspace/ui-web/data-table/data-table-skeleton";
import { DataTableToolbar } from "@workspace/ui-web/data-table/data-table-toolbar";

import { useDataTable } from "~/modules/common/hooks/use-data-table";
import { organization } from "~/modules/organization/lib/api";
import { isCompactTable } from "~/modules/organization/lib/compact-table";

import { useColumns } from "./columns";

interface InvitationsDataTableProps {
  readonly organizationId: string;
}

export const InvitationsDataTable = ({
  organizationId,
}: InvitationsDataTableProps) => {
  const columns = useColumns();

  const { table, query } = useDataTable({
    persistance: "local",
    columns,
    initialState: {
      sorting: [
        {
          id: "expiresAt",
          desc: true,
        },
      ],
      columnFilters: [
        {
          id: "status",
          value: [InvitationStatus.PENDING],
        },
      ],
    },
    enableRowSelection: false,
    query: ({ page, perPage, sorting, filters }) =>
      organization.queries.invitations.getAll({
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
        filterCount={4}
        cellWidths={["20rem", "5rem", "5rem", "10rem", "2.5rem"]}
        shrinkZero
      />
    );
  }

  // The status filter stays (pending is only the default view); the pager
  // goes while every invitation fits on one page (#292).
  const fitsOnePage = isCompactTable({
    total: query.data?.total,
    isFiltered: false,
    isPlaceholderData: query.isPlaceholderData,
    pageIndex: table.state.pagination.pageIndex,
  });

  return (
    <div className="flex flex-col gap-2">
      <DataTableToolbar table={table} />
      <DataTable table={table} hidePagination={fitsOnePage} />
    </div>
  );
};
