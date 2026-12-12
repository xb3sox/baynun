import { useMutation, useQueryClient } from "@tanstack/react-query";
import dayjs from "dayjs";

import {
  getAllRolesAtOrBelow,
  InvitationStatus,
  MemberRole,
} from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Avatar, AvatarFallback } from "@workspace/ui-web/avatar";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { organization } from "~/modules/organization/lib/api";

import { useActiveOrganization } from "../../hooks/use-active-organization";
import { checkPermission } from "../../hooks/use-permission";

import type { ColumnDef } from "@tanstack/react-table";
import type { Invitation } from "@workspace/auth";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

export const Actions = ({ invitation }: { invitation: Invitation }) => {
  const { t } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  // One member read per row: each useActiveOrganization call schedules its
  // own setActive sync, so do not call it once per permission.
  const member = useActiveOrganization();
  const invite = checkPermission(member, { invitation: ["create"] });
  const cancel = checkPermission(member, { invitation: ["cancel"] });

  const resendInvitation = useMutation({
    ...organization.mutations.invitations.resend,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        organization.queries.invitations.getAll({
          id: invitation.organizationId,
        }),
      );
      toast.add({ title: t("invitations.resend.success"), type: "success" });
    },
  });

  const cancelInvitation = useMutation({
    ...organization.mutations.invitations.cancel,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        organization.queries.invitations.getAll({
          id: invitation.organizationId,
        }),
      );
      toast.add({ title: t("invitations.cancel.success"), type: "success" });
    },
  });

  const hasInvitePermission =
    invite.allowed &&
    !!invite.role &&
    getAllRolesAtOrBelow(invite.role).includes(invitation.role);

  const hasCancelPermission =
    cancel.allowed &&
    !!cancel.role &&
    getAllRolesAtOrBelow(cancel.role).includes(invitation.role);

  const groups = [
    hasInvitePermission
      ? [
          (() => {
            const isPending =
              resendInvitation.isPending &&
              resendInvitation.variables.email === invitation.email &&
              resendInvitation.variables.organizationId ===
                invitation.organizationId;
            return (
              <DropdownMenuItem
                onClick={() => resendInvitation.mutate(invitation)}
                disabled={isPending}
                key={`resend-${invitation.id}`}
              >
                {t("resend")}
                {isPending && <Spinner className="ms-auto text-current" />}
              </DropdownMenuItem>
            );
          })(),
        ]
      : null,
    hasCancelPermission
      ? [
          (() => {
            const isPending =
              cancelInvitation.isPending &&
              cancelInvitation.variables.invitationId === invitation.id;

            return (
              <DropdownMenuItem
                variant="destructive"
                onClick={() =>
                  cancelInvitation.mutate({
                    invitationId: invitation.id,
                  })
                }
                disabled={isPending}
                key={`cancel-${invitation.id}`}
              >
                {t("cancel")}
                {isPending && <Spinner className="ms-auto text-current" />}
              </DropdownMenuItem>
            );
          })(),
        ]
      : null,
  ].filter((group) => group?.filter(Boolean).length);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon" disabled={groups.length <= 0}>
            <span className="sr-only">{t("actions")}</span>
            <Icons.Ellipsis className="size-4" />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-40">
        {groups.flatMap((group, idx, array) =>
          idx < array.length - 1
            ? [group, <DropdownMenuSeparator key={`sep-${idx}`} />]
            : [group],
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export const useColumns = (): ColumnDef<DataTableFeatures, Invitation>[] => {
  const { t, i18n } = useTranslation("common");

  return [
    {
      id: "email",
      accessorKey: "email",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("email")} />
      ),
      cell: ({ row }) => {
        return (
          <div className="flex items-center gap-3">
            <Avatar>
              <AvatarFallback>
                <Icons.UserRound className="w-5" />
              </AvatarFallback>
            </Avatar>
            <span className="truncate font-medium">{row.original.email}</span>
          </div>
        );
      },
      enableHiding: false,
      meta: {
        placeholder: `${t("search")}...`,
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
        return <Badge variant="outline">{t(row.original.role)}</Badge>;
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
        return <Badge variant="secondary">{t(row.original.status)}</Badge>;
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
        <div className="ms-auto w-fit">
          <DataTableColumnHeader column={column} title={t("expiresAt")} />
        </div>
      ),
      cell: ({ row }) => {
        return (
          <div
            className={cn("ms-auto text-end", {
              "text-destructive": dayjs(row.original.expiresAt).isBefore(
                dayjs(),
              ),
            })}
          >
            {new Date(row.original.expiresAt).toLocaleString(i18n.language, {
              hour: "2-digit",
              minute: "2-digit",
              year: "numeric",
              month: "numeric",
              day: "2-digit",
            })}
          </div>
        );
      },
      meta: {
        label: t("expiresAt"),
        variant: "dateRange",
      },
      enableColumnFilter: true,
    },
    {
      id: "actions",
      // Named for screen readers (axe empty-table-header, #292).
      header: () => <span className="sr-only">{t("actions")}</span>,
      cell: ({ row }) => (
        <div className="ms-auto w-fit">
          <Actions invitation={row.original} />
        </div>
      ),
      enableHiding: false,
    },
  ];
};
