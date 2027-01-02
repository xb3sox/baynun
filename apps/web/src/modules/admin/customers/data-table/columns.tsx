import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { CopyValue } from "~/modules/common/records/copy-value";
import { formatDate } from "~/modules/common/records/format";
import { WorkspaceLogo } from "~/modules/common/records/workspace-logo";
import { MemberAvatar } from "~/modules/organization/members/member-name";

import { DateCell, NameCell } from "../../users/table/name-cell";

import type { ColumnDef } from "@tanstack/react-table";
import type { GetCustomersResponse } from "@workspace/api/schema";
import type { User } from "@workspace/auth";
import type { Organization } from "@workspace/auth";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

type CustomerRow = GetCustomersResponse["data"][number] & {
  user: Pick<User, "name" | "image"> | null;
  organization: Pick<Organization, "name" | "logo"> | null;
};

export const useColumns = (options?: {
  max?: { subscriptions: number; orders: number };
  options?: { provider: string[] };
}): ColumnDef<DataTableFeatures, CustomerRow>[] => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const { data: session } = authClient.useSession();

  return [
    {
      id: "q",
      accessorKey: "q",
      meta: {
        placeholder: t("admin:list.searchName"),
        variant: "text",
      },
      enableHiding: false,
      enableColumnFilter: true,
    },
    {
      id: "name",
      accessorFn: (row) => row.user?.name ?? row.organization?.name ?? "-",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("name")} />
      ),
      cell: ({ row }) => {
        const { user, organization, referenceId, externalId } = row.original;
        const name = user?.name ?? organization?.name ?? "-";

        return (
          <div className="flex min-w-0 flex-col items-start gap-0.5">
            <NameCell
              href={
                user
                  ? pathsConfig.admin.users.user(referenceId)
                  : organization
                    ? pathsConfig.admin.organizations.organization(referenceId)
                    : undefined
              }
              name={name}
              picture={
                user ? (
                  <MemberAvatar name={name} image={user.image} size="sm" />
                ) : (
                  <WorkspaceLogo
                    name={name}
                    logo={organization?.logo}
                    size={32}
                  />
                )
              }
            >
              {user && referenceId === session?.user.id && (
                <Badge variant="outline">{t("you")}</Badge>
              )}
            </NameCell>
            {/* Above the row's link, so it can be copied. */}
            <span className="text-muted-foreground relative z-1 ms-11 text-[0.8125rem]">
              <CopyValue value={externalId} label={t("admin:list.copyId")} />
            </span>
          </div>
        );
      },
      meta: { label: t("name") },
      enableHiding: false,
    },
    {
      id: "provider",
      accessorKey: "provider",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("provider")} />
      ),
      cell: ({ row }) => (
        <span className="capitalize">{row.original.provider}</span>
      ),
      meta: {
        label: t("provider"),
        variant: "multiSelect",
        options: options?.options?.provider.map((provider) => ({
          label: provider.charAt(0).toUpperCase() + provider.slice(1),
          value: provider,
        })),
      },
      enableColumnFilter: true,
    },
    {
      id: "subscriptions",
      accessorKey: "subscriptions",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("subscriptions")} />
      ),
      meta: {
        label: t("subscriptions"),
        range: [0, options?.max?.subscriptions ?? 10],
        variant: "range",
      },
      enableColumnFilter: true,
    },
    {
      id: "orders",
      accessorKey: "orders",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("orders")} />
      ),
      meta: {
        label: t("orders"),
        range: [0, options?.max?.orders ?? 10],
        variant: "range",
      },
      enableColumnFilter: true,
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
