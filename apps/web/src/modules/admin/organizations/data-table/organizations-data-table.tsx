"use client";

import { use } from "react";

import { useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";

import { useDataTable } from "~/modules/common/hooks/use-data-table";

import { ListTable } from "../../users/table/list-table";
import { useColumns } from "./columns";

import type { GetOrganizationsResponse } from "@workspace/api/schema";

interface OrganizationsDataTableProps {
  readonly promise: Promise<GetOrganizationsResponse>;
  readonly perPage: number;
}

export const OrganizationsDataTable = ({
  promise,
  perPage,
}: OrganizationsDataTableProps) => {
  const { t } = useTranslation("admin");
  const { data, total, max } = use<GetOrganizationsResponse>(promise);
  const columns = useColumns({ max });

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
    <ListTable
      table={table}
      total={total}
      icon={<Icons.Building />}
      emptyText={t("organizations.empty")}
      line="slug"
      plain={["createdAt"]}
    />
  );
};
