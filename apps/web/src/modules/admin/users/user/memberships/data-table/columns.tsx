"use client";

import { MemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";

import { pathsConfig } from "~/config/paths";
import { MemberActions } from "~/modules/admin/organizations/organization/members/data-table/columns";
import { DateCell, NameCell } from "~/modules/admin/users/table/name-cell";
import { formatDate } from "~/modules/common/records/format";
import { WorkspaceLogo } from "~/modules/common/records/workspace-logo";

import type { ColumnDef } from "@tanstack/react-table";
import type { GetUserMembershipsResponse } from "@workspace/api/schema";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

export const useColumns = (): ColumnDef<
  DataTableFeatures,
  GetUserMembershipsResponse["data"][number]
>[] => {
  const { t, i18n } = useTranslation(["common", "admin"]);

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
            row.original.organizationId,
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
      id: "createdAt",
      accessorKey: "createdAt",
      header: ({ column }) => (
        <DataTableColumnHeader
          column={column}
          title={t("joinedAt")}
          data-fit=""
        />
      ),
      cell: ({ row }) => (
        <DateCell>{formatDate(row.original.createdAt, i18n.language)}</DateCell>
      ),
      meta: {
        label: t("joinedAt"),
        variant: "dateRange",
      },
      enableColumnFilter: true,
    },
    {
      id: "actions",
      cell: ({ row }) => (
        <div className="relative z-1 ms-auto w-fit">
          <MemberActions member={row.original} />
        </div>
      ),
      enableHiding: false,
    },
  ];
};
