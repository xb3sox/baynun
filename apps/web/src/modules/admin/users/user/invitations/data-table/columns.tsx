import { InvitationStatus, MemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";

import { pathsConfig } from "~/config/paths";
import {
  ExpiryDate,
  InvitationActions,
} from "~/modules/admin/organizations/organization/invitations/data-table/columns";
import { NameCell } from "~/modules/admin/users/table/name-cell";
import { WorkspaceLogo } from "~/modules/common/records/workspace-logo";

import type { ColumnDef } from "@tanstack/react-table";
import type { GetUserInvitationsResponse } from "@workspace/api/schema";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

export const useColumns = (): ColumnDef<
  DataTableFeatures,
  GetUserInvitationsResponse["data"][number]
>[] => {
  const { t } = useTranslation(["common", "admin"]);

  return [
    {
      id: "organization.name",
      accessorKey: "organization.name",
      header: ({ column }) => (
        <DataTableColumnHeader
          column={column}
          title={t("admin:users.workspace")}
        />
      ),
      cell: ({ row }) => (
        <NameCell
          href={pathsConfig.admin.organizations.organization(
            row.original.organization.id,
          )}
          name={row.original.organization.name}
          picture={
            <WorkspaceLogo
              name={row.original.organization.name}
              logo={row.original.organization.logo}
              size={32}
            />
          }
        />
      ),
      meta: { label: t("admin:users.workspace") },
      enableHiding: false,
    },
    {
      id: "role",
      accessorKey: "role",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("role")} />
      ),
      cell: ({ row }) => {
        return t(row.original.role);
      },
      meta: {
        label: t("role"),
        variant: "multiSelect",
        options: Object.values(MemberRole).map((role) => ({
          label: t(role),
          value: role,
        })),
      },
      enableColumnFilter: true,
    },
    {
      id: "status",
      accessorKey: "status",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("status")} />
      ),
      cell: ({ row }) => {
        return t(row.original.status);
      },
      meta: {
        label: t("status"),
        variant: "multiSelect",
        options: Object.values(InvitationStatus).map((status) => ({
          label: t(status),
          value: status,
        })),
      },
      enableColumnFilter: true,
    },
    {
      id: "expiresAt",
      accessorKey: "expiresAt",
      header: ({ column }) => (
        <DataTableColumnHeader
          column={column}
          title={t("expiresAt")}
          data-fit=""
        />
      ),
      cell: ({ row }) => <ExpiryDate value={row.original.expiresAt} />,
      meta: {
        label: t("expiresAt"),
        variant: "dateRange",
      },
      enableColumnFilter: true,
    },
    {
      id: "actions",
      cell: ({ row }) => (
        <div className="relative z-1 ms-auto w-fit">
          <InvitationActions invitation={row.original} />
        </div>
      ),
      enableHiding: false,
    },
  ];
};
