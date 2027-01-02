"use client";

import { useTranslation } from "@workspace/i18n";
import { pickBy } from "@workspace/shared/utils";

import { admin } from "~/modules/admin/lib/api";
import { RelatedTable } from "~/modules/admin/users/table/related-table";
import { useDataTable } from "~/modules/common/hooks/use-data-table";

import { useColumns } from "./columns";

export const MembersDataTable = ({
  organizationId,
}: {
  readonly organizationId: string;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const columns = useColumns();

  const { table, query } = useDataTable({
    persistance: "local",
    columns,
    initialState: {
      sorting: [{ id: "user.name", desc: false }],
      columnVisibility: { q: false },
    },
    enableRowSelection: false,
    query: ({ page, perPage, sorting, filters }) =>
      admin.queries.organizations.getMembers({
        id: organizationId,
        page: page.toString(),
        perPage: perPage.toString(),
        sort: JSON.stringify(sorting),
        ...pickBy(filters, Boolean),
      }),
  });

  return (
    <RelatedTable
      id="account-section-0"
      title={t("common:members")}
      isTitleHidden
      table={table}
      query={query}
      emptyText={t("admin:organizations.organization.members.empty")}
      columns={5}
      line="user.email"
      plain={["role", "createdAt"]}
    />
  );
};
