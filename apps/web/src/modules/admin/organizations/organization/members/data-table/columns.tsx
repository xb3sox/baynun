"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { MemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { admin } from "~/modules/admin/lib/api";
import { errorMessage } from "~/modules/admin/users/table/error-message";
import { DateCell, NameCell } from "~/modules/admin/users/table/name-cell";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { formatDate, isolate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { MemberAvatar } from "~/modules/organization/members/member-name";

import { UpdateMemberRoleModal } from "../update-member-role";

import type { ColumnDef } from "@tanstack/react-table";
import type { Member } from "@workspace/auth";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

export const MemberActions = ({ member }: { member: Member }) => {
  const { t } = useTranslation(["common", "organization", "admin"]);
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<"role" | "remove" | null>(null);
  const name = member.user?.name ?? "";

  const remove = useMutation({
    ...admin.mutations.organizations.members.remove,
    onError: () => undefined,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        admin.queries.organizations.getMembers({
          id: member.organizationId,
        }),
      );
      await queryClient.invalidateQueries(
        admin.queries.users.getMemberships({
          id: member.userId,
        }),
      );
      toast.add({
        title: t("organization:members.remove.success"),
        type: "success",
      });
      setDialog(null);
    },
  });

  return (
    <>
      <RowMenu name={name}>
        <DropdownMenuItem onClick={() => setDialog("role")}>
          {t("organization:members.update.role.cta")}
        </DropdownMenuItem>
        <DropdownMenuItem
          variant="destructive"
          onClick={() => setDialog("remove")}
        >
          {t("common:remove")}
        </DropdownMenuItem>
      </RowMenu>
      {dialog === "role" && (
        <UpdateMemberRoleModal
          member={member}
          onClose={() => setDialog(null)}
        />
      )}
      <ConfirmDialog
        open={dialog === "remove"}
        onOpenChange={(open) => {
          if (open) return;
          remove.reset();
          setDialog(null);
        }}
        destructive
        keepOpen
        pending={remove.isPending}
        error={errorMessage(remove.error, t("common:error.general"))}
        title={t("organization:members.remove.title", { name: isolate(name) })}
        description={t("organization:members.remove.description", {
          name: isolate(name),
        })}
        confirmLabel={t("common:remove")}
        onConfirm={() =>
          remove.mutate({ id: member.organizationId, memberId: member.id })
        }
      />
    </>
  );
};

export const useColumns = (): ColumnDef<DataTableFeatures, Member>[] => {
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
      id: "user.name",
      accessorKey: "user.name",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("name")} />
      ),
      cell: ({ row }) => (
        <NameCell
          href={pathsConfig.admin.users.user(row.original.userId)}
          name={row.original.user.name}
          picture={
            <MemberAvatar
              name={row.original.user.name}
              image={row.original.user.image}
              size="sm"
            />
          }
        >
          {row.original.userId === session?.user.id && (
            <Badge variant="outline">{t("you")}</Badge>
          )}
        </NameCell>
      ),
      meta: { label: t("name") },
      enableHiding: false,
    },
    {
      id: "user.email",
      accessorKey: "user.email",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("email")} />
      ),
      cell: ({ row }) => (
        <bdi dir="ltr" className="wrap-anywhere whitespace-normal">
          {row.original.user.email}
        </bdi>
      ),
      meta: { label: t("email") },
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
