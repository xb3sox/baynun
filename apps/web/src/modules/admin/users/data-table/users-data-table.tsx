"use client";

import { use } from "react";

import { useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";

import { useDataTable } from "~/modules/common/hooks/use-data-table";

import { ListTable } from "../table/list-table";
import { useColumns } from "./columns";

import type { GetUsersResponse } from "@workspace/api/schema";

interface UsersDataTableProps {
  readonly promise: Promise<Awaited<GetUsersResponse>>;
  readonly perPage: number;
}

export const UsersDataTable = ({ promise, perPage }: UsersDataTableProps) => {
  const columns = useColumns();
  const { t } = useTranslation("admin");
  const { data, total } = use(promise);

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
        banned: false,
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
      icon={<Icons.UsersRound />}
      emptyText={t("users.empty")}
      line="email"
      plain={["role", "createdAt"]}
      // On a phone it is on the person's own page.
      phoneHidden={["twoFactorEnabled"]}
    />
  );
};
