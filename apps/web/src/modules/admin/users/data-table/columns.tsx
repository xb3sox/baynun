import { UserRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { formatDate } from "~/modules/common/records/format";
import { MemberAvatar } from "~/modules/organization/members/member-name";

import { DateCell, NameCell } from "../table/name-cell";

import type { ColumnDef } from "@tanstack/react-table";
import type { User } from "@workspace/auth";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

export const useColumns = (): ColumnDef<DataTableFeatures, User>[] => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const { data: session } = authClient.useSession();

  return [
    {
      id: "q",
      accessorKey: "q",
      meta: {
        placeholder: t("admin:list.searchNameEmail"),
        variant: "text",
      },
      enableHiding: false,
      enableColumnFilter: true,
    },
    {
      id: "name",
      accessorKey: "name",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("name")} />
      ),
      cell: ({ row }) => (
        <NameCell
          href={pathsConfig.admin.users.user(row.original.id)}
          name={row.original.name}
          picture={
            <MemberAvatar
              name={row.original.name}
              image={row.original.image}
              size="sm"
            />
          }
        >
          {row.original.id === session?.user.id && (
            <Badge variant="outline">{t("you")}</Badge>
          )}
          {row.original.banned && (
            <Badge variant="destructive">{t("banned")}</Badge>
          )}
          {!row.original.emailVerified && (
            <Badge variant="outline" className="ms-auto md:hidden">
              {t("unverified")}
            </Badge>
          )}
        </NameCell>
      ),
      meta: { label: t("name") },
      enableHiding: false,
    },
    {
      id: "email",
      accessorKey: "email",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("email")} />
      ),
      cell: ({ row }) => (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 md:justify-between">
          <bdi
            dir="ltr"
            className="min-w-0 wrap-anywhere whitespace-normal max-md:truncate"
          >
            {row.original.email}
          </bdi>
          {!row.original.emailVerified && (
            <Badge variant="outline" className="max-md:hidden">
              {t("unverified")}
            </Badge>
          )}
        </span>
      ),
      meta: { label: t("email") },
    },
    {
      id: "role",
      accessorKey: "role",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("role")} />
      ),
      cell: ({ row }) => (
        <span className="flex flex-wrap gap-x-2">
          {(row.original.role ?? UserRole.USER).split(",").map((role) => (
            <span key={role}>
              {role === UserRole.ADMIN || role === UserRole.USER
                ? t(role)
                : role}
            </span>
          ))}
        </span>
      ),
      meta: {
        label: t("role"),
        variant: "multiSelect",
        options: Object.values(UserRole).map((role) => ({
          label: t(role),
          value: role,
        })),
      },
      enableColumnFilter: true,
    },
    {
      id: "twoFactorEnabled",
      accessorKey: "twoFactorEnabled",
      header: ({ column }) => (
        <DataTableColumnHeader
          column={column}
          title={t("admin:users.twoFactor")}
        />
      ),
      cell: ({ row }) =>
        row.original.twoFactorEnabled ? (
          t("admin:users.twoFactorOn")
        ) : (
          <span className="text-muted-foreground">
            {t("admin:users.twoFactorOff")}
          </span>
        ),
      meta: {
        label: t("admin:users.twoFactor"),
        variant: "multiSelect",
        options: [
          { label: t("admin:users.twoFactorOn"), value: "true" },
          { label: t("admin:users.twoFactorOff"), value: "false" },
        ],
      },
      enableColumnFilter: true,
    },
    {
      // Never a column: the name carries the mark. Here for its filter.
      id: "banned",
      accessorKey: "banned",
      meta: {
        label: t("admin:users.banStatus"),
        variant: "multiSelect",
        options: [
          { label: t("banned"), value: "true" },
          { label: t("notBanned"), value: "false" },
        ],
      },
      enableHiding: false,
      enableSorting: false,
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
