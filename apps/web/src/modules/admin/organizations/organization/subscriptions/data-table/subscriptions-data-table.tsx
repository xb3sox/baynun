"use client";

import { useTranslation } from "@workspace/i18n";
import { pickBy } from "@workspace/shared/utils";

import { admin } from "~/modules/admin/lib/api";
import { RelatedTable } from "~/modules/admin/users/table/related-table";
import { useColumns } from "~/modules/admin/users/user/subscriptions/data-table/columns";
import { useDataTable } from "~/modules/common/hooks/use-data-table";

export const SubscriptionsDataTable = ({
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
      sorting: [{ id: "createdAt", desc: true }],
    },
    enableRowSelection: false,
    query: ({ page, perPage, sorting, filters }) =>
      admin.queries.organizations.getSubscriptions({
        id: organizationId,
        page: page.toString(),
        perPage: perPage.toString(),
        sort: JSON.stringify(sorting),
        ...pickBy(filters, Boolean),
      }),
  });

  return (
    <RelatedTable
      title={t("common:subscriptions")}
      table={table}
      query={query}
      emptyText={t("admin:users.user.subscriptions.empty")}
      columns={5}
    />
  );
};
