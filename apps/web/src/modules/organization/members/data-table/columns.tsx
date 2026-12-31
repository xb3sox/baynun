"use client";

import { MemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";

import { formatDate } from "~/modules/common/records/format";
import { LtrValue } from "~/modules/common/records/values";

import { MemberAvatar, MemberName } from "../member-name";

import type { ColumnDef } from "@tanstack/react-table";
import type { Member } from "@workspace/auth";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

/** Who they are, their role and since when. Search looks at name and email. */
export const useColumns = ({
  userId,
  renderMenu,
}: {
  /** The person looking at the list. */
  userId: string | undefined;
  /** The "..." of a row. Without it the list has no such column. */
  renderMenu?: (member: Member) => React.ReactNode;
}): ColumnDef<DataTableFeatures, Member>[] => {
  const { t, i18n } = useTranslation(["common", "organization"]);

  return [
    {
      id: "q",
      accessorKey: "q",
      meta: {
        placeholder: t("organization:members.search"),
        variant: "text",
      },
      enableHiding: false,
      enableColumnFilter: true,
    },
    {
      id: "user.name",
      accessorKey: "user.name",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("common:name")} />
      ),
      cell: ({ row: { original: member } }) => (
        <div className="flex items-center gap-3">
          <MemberAvatar name={member.user.name} image={member.user.image} />
          <div className="min-w-0 wrap-anywhere">
            <MemberName
              name={member.user.name}
              isMe={member.userId === userId}
            />
            <p className="text-muted-foreground text-[0.8125rem]">
              <LtrValue>{member.user.email}</LtrValue>
            </p>
          </div>
        </div>
      ),
      enableHiding: false,
    },
    {
      id: "role",
      accessorKey: "role",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("role")} />
      ),
      cell: ({ row }) => t(row.original.role),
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
        <div className="ms-auto w-fit">
          <DataTableColumnHeader
            column={column}
            title={t("organization:members.joined")}
          />
        </div>
      ),
      cell: ({ row }) => (
        <div className="text-muted-foreground text-end tabular-nums">
          {formatDate(row.original.createdAt, i18n.language)}
        </div>
      ),
      meta: {
        label: t("organization:members.joined"),
        variant: "dateRange",
      },
      enableColumnFilter: true,
    },
    ...(renderMenu
      ? [
          {
            id: "actions",
            // Named for screen readers (axe empty-table-header, #292).
            header: () => <span className="sr-only">{t("actions")}</span>,
            cell: ({ row }) => (
              <div className="-me-2 flex min-w-8 justify-end">
                {renderMenu(row.original)}
              </div>
            ),
            enableHiding: false,
          } satisfies ColumnDef<DataTableFeatures, Member>,
        ]
      : []),
  ];
};
