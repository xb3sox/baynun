import { useMutation, useQueryClient } from "@tanstack/react-query";
import dayjs from "dayjs";
import { useState } from "react";

import { InvitationStatus, MemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { toast } from "@workspace/ui-web/toast";

import { admin } from "~/modules/admin/lib/api";
import { errorMessage } from "~/modules/admin/users/table/error-message";
import { DateCell } from "~/modules/admin/users/table/name-cell";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { formatDate, isolate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";

import type { ColumnDef } from "@tanstack/react-table";
import type { Invitation } from "@workspace/auth";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

export const InvitationActions = ({
  invitation,
}: {
  invitation: Invitation;
}) => {
  const { t } = useTranslation(["common", "organization", "admin"]);
  const queryClient = useQueryClient();
  const [isConfirming, setIsConfirming] = useState(false);

  const cancel = useMutation({
    ...admin.mutations.organizations.invitations.delete,
    onError: () => undefined,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        admin.queries.organizations.getInvitations({
          id: invitation.organizationId,
        }),
      );
      toast.add({
        title: t("organization:invitations.cancel.success"),
        type: "success",
      });
      setIsConfirming(false);
    },
  });

  return (
    <>
      <RowMenu name={invitation.email}>
        <DropdownMenuItem
          variant="destructive"
          onClick={() => setIsConfirming(true)}
        >
          {t("admin:invitations.cancel.action")}
        </DropdownMenuItem>
      </RowMenu>
      <ConfirmDialog
        open={isConfirming}
        onOpenChange={(open) => {
          if (!open) cancel.reset();
          setIsConfirming(open);
        }}
        destructive
        keepOpen
        pending={cancel.isPending}
        error={errorMessage(cancel.error, t("common:error.general"))}
        title={t("admin:invitations.cancel.title", {
          email: isolate(invitation.email),
        })}
        description={t("admin:invitations.cancel.description")}
        cancelLabel={t("admin:invitations.cancel.keep")}
        confirmLabel={t("admin:invitations.cancel.action")}
        onConfirm={() =>
          cancel.mutate({
            id: invitation.organizationId,
            invitationId: invitation.id,
          })
        }
      />
    </>
  );
};

/** A date, marked in words once it has passed. */
export function ExpiryDate({ value }: { value: string | Date }) {
  const { t, i18n } = useTranslation("common");
  return (
    <DateCell>
      {formatDate(value, i18n.language)}
      {dayjs(value).isBefore(dayjs()) && (
        <span className="text-destructive ms-2">{t("expired")}</span>
      )}
    </DateCell>
  );
}

export const useColumns = (): ColumnDef<DataTableFeatures, Invitation>[] => {
  const { t } = useTranslation(["common", "admin"]);

  return [
    {
      id: "email",
      accessorKey: "email",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("email")} />
      ),
      cell: ({ row }) => (
        <bdi dir="ltr" className="font-medium wrap-anywhere whitespace-normal">
          {row.original.email}
        </bdi>
      ),
      enableHiding: false,
      meta: {
        placeholder: t("admin:list.searchNameEmail"),
        label: t("email"),
        variant: "text",
      },
      enableColumnFilter: true,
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
