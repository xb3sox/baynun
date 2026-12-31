"use client";

import { useTranslation } from "@workspace/i18n";
import { pickBy } from "@workspace/shared/utils";

import { admin } from "~/modules/admin/lib/api";
import { RelatedTable } from "~/modules/admin/users/table/related-table";
import { useDataTable } from "~/modules/common/hooks/use-data-table";

import { useColumns } from "./columns";

export const InvitationsDataTable = ({
  userId,
}: {
  readonly userId: string;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const columns = useColumns();

  const { table, query } = useDataTable({
    persistance: "local",
    columns,
    initialState: {
      sorting: [{ id: "expiresAt", desc: true }],
    },
    enableRowSelection: false,
    query: ({ page, perPage, sorting, filters }) =>
      admin.queries.users.getInvitations({
        id: userId,
        page: page.toString(),
        perPage: perPage.toString(),
        sort: JSON.stringify(sorting),
        ...pickBy(filters, Boolean),
      }),
  });

  return (
    <RelatedTable
      title={t("common:invitations")}
      table={table}
      query={query}
      emptyText={t("admin:users.user.invitations.empty")}
      columns={5}
    />
  );
};
