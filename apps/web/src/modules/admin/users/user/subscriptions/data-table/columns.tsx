import { findPlanByVariantId, SubscriptionStatus } from "@workspace/billing";
import { isKey, useTranslation } from "@workspace/i18n";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";

import { DateCell } from "~/modules/admin/users/table/name-cell";
import { CopyValue } from "~/modules/common/records/copy-value";
import { formatDate } from "~/modules/common/records/format";

import type { ColumnDef } from "@tanstack/react-table";
import type { Subscription } from "@workspace/billing";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

export const useColumns = (): ColumnDef<DataTableFeatures, Subscription>[] => {
  const { t, i18n } = useTranslation(["common", "billing"]);

  return [
    {
      id: "externalId",
      accessorKey: "externalId",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("externalId")} />
      ),
      meta: {
        label: t("externalId"),
      },
      cell: ({ row }) => (
        <span className="text-[0.8125rem]">
          <CopyValue value={row.original.externalId} label={t("externalId")} />
        </span>
      ),
    },
    {
      id: "plan",
      accessorKey: "plan",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("common:plan")} />
      ),
      cell: ({ row }) => {
        const { plan } = findPlanByVariantId(row.original.variantId);

        if (!plan) {
          return <span>-</span>;
        }

        return isKey(plan.name, i18n, "billing") ? t(plan.name) : plan.name;
      },
      meta: {
        label: t("common:plan"),
      },
      enableSorting: false,
    },
    {
      id: "status",
      accessorKey: "status",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("common:status")} />
      ),
      cell: ({ row }) => {
        const statusKey = `subscription.status.${row.original.status.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())}`;

        return isKey(statusKey, i18n, "billing") ? t(statusKey) : statusKey;
      },
      meta: {
        label: t("common:status"),
        variant: "multiSelect",
        options: Object.values(SubscriptionStatus).map((status) => {
          const statusKey = `subscription.status.${status.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())}`;
          return {
            label: isKey(statusKey, i18n, "billing") ? t(statusKey) : statusKey,
            value: status,
          };
        }),
      },
      enableColumnFilter: true,
    },
    {
      id: "store",
      accessorKey: "store",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("store")} />
      ),
      cell: ({ row }) => (
        <span className="capitalize">{row.original.store}</span>
      ),
      meta: {
        label: t("store"),
      },
    },
    {
      id: "createdAt",
      accessorKey: "createdAt",
      header: ({ column }) => (
        <DataTableColumnHeader
          column={column}
          title={t("createdAt")}
          data-fit=""
        />
      ),
      cell: ({ row }) => (
        <DateCell>{formatDate(row.original.createdAt, i18n.language)}</DateCell>
      ),
      meta: {
        label: t("createdAt"),
        variant: "dateRange",
      },
      enableColumnFilter: true,
    },
  ];
};
