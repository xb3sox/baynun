"use client";

import { useTranslation } from "@workspace/i18n";
import { pickBy } from "@workspace/shared/utils";

import { admin } from "~/modules/admin/lib/api";
import { RelatedTable } from "~/modules/admin/users/table/related-table";
import { useDataTable } from "~/modules/common/hooks/use-data-table";

import { useColumns } from "./columns";

export const MembershipsDataTable = ({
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
      sorting: [{ id: "organization.name", desc: false }],
    },
    enableRowSelection: false,
    query: ({ page, perPage, sorting, filters }) =>
      admin.queries.users.getMemberships({
        id: userId,
        page: page.toString(),
        perPage: perPage.toString(),
        sort: JSON.stringify(sorting),
        ...pickBy(filters, Boolean),
      }),
  });

  return (
    <RelatedTable
      id="account-section-0"
      title={t("admin:users.user.memberships.title")}
      isTitleHidden
      table={table}
      query={query}
      emptyText={t("admin:users.user.memberships.empty")}
      columns={4}
      plain={["role", "createdAt"]}
    />
  );
};
