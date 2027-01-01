"use client";

import { useTranslation } from "@workspace/i18n";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";

import { pathsConfig } from "~/config/paths";
import { formatDate } from "~/modules/common/records/format";
import { WorkspaceLogo } from "~/modules/common/records/workspace-logo";

import { DateCell, NameCell } from "../../users/table/name-cell";

import type { ColumnDef } from "@tanstack/react-table";
import type { GetOrganizationsResponse } from "@workspace/api/schema";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

type Row = GetOrganizationsResponse["data"][number];

export const useColumns = (options?: {
  max?: { members: number };
}): ColumnDef<DataTableFeatures, Row>[] => {
  const { t, i18n } = useTranslation(["common", "admin"]);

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
      accessorKey: "name",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("name")} />
      ),
      cell: ({ row }) => (
        <NameCell
          href={pathsConfig.admin.organizations.organization(row.original.id)}
          name={row.original.name}
          picture={
            <WorkspaceLogo
              name={row.original.name}
              logo={row.original.logo}
              size={32}
            />
          }
        />
      ),
      meta: { label: t("name") },
      enableHiding: false,
    },
    {
      id: "slug",
      accessorKey: "slug",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("slug")} />
      ),
      cell: ({ row }) => (
        <bdi dir="ltr" className="wrap-anywhere whitespace-normal">
          /{row.original.slug}
        </bdi>
      ),
      meta: {
        label: t("slug"),
      },
    },
    {
      id: "members",
      accessorKey: "members",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("members")} />
      ),
      cell: ({ row }) => {
        return <span className="tabular-nums">{row.original.members}</span>;
      },
      meta: {
        label: t("members"),
        variant: "range",
        range: [0, options?.max?.members ?? 100],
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
