import { useMutation, useQueryClient } from "@tanstack/react-query";

import {
  getAllRolesAtOrBelow,
  InvitationStatus,
  MemberRole,
} from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { toast } from "@workspace/ui-web/toast";

import {
  formatDate,
  formatDateTime,
  isolate,
} from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { LtrValue } from "~/modules/common/records/values";
import { organization } from "~/modules/organization/lib/api";

import { focusList } from "../../lib/focus-list";
import { invitationState } from "../../lib/invitation-state";

import type { InvitationState } from "../../lib/invitation-state";
import type { MemberAccess } from "../../lib/use-member-access";
import type { ColumnDef } from "@tanstack/react-table";
import type { Invitation } from "@workspace/auth";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";
import type { StatusDotTone } from "@workspace/ui-web/status-dot";

/**
 * Send it again unless it was accepted; cancel it while it is open. Sending it
 * again is all an expired one needs, so there it stands beside the menu.
 */
export const Actions = ({
  invitation,
  access,
}: {
  invitation: Invitation;
  /** Read once for the whole list: a read per row syncs the workspace again. */
  access: MemberAccess;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const isExpired = invitationState(invitation) === "expired";
  const refresh = () =>
    queryClient.invalidateQueries(
      organization.queries.invitations.getAll({
        id: invitation.organizationId,
      }),
    );

  const resendInvitation = useMutation({
    ...organization.mutations.invitations.resend,
    onSuccess: async () => {
      await refresh();
      toast.add({
        title: t("organization:invitations.resend.success"),
        type: "success",
      });
      // The button is gone with the old state.
      if (isExpired) focusList();
    },
  });

  const cancelInvitation = useMutation({
    ...organization.mutations.invitations.cancel,
    onSuccess: async () => {
      await refresh();
      toast.add({
        title: t("organization:invitations.cancel.success"),
        type: "success",
      });
      focusList();
    },
  });

  const isWithinReach =
    !!access.role &&
    getAllRolesAtOrBelow(access.role).includes(invitation.role);
  const canResend =
    isWithinReach &&
    invitation.status !== InvitationStatus.ACCEPTED &&
    access.can({ invitation: ["create"] });
  const canCancel =
    isWithinReach &&
    invitation.status === InvitationStatus.PENDING &&
    access.can({ invitation: ["cancel"] });

  if (!canResend && !canCancel) return null;
  const isBusy = resendInvitation.isPending || cancelInvitation.isPending;
  const hasButton = isExpired && canResend;
  const resend = () => resendInvitation.mutate(invitation);
  const button = hasButton ? (
    <Button
      variant="ghost"
      size="sm"
      className="max-md:col-span-2 max-md:col-start-2 max-md:row-start-2"
      aria-label={`${t("resend")} ${isolate(invitation.email)}`}
      disabled={isBusy}
      onClick={resend}
    >
      {resendInvitation.isPending ? <Spinner /> : null}
      {t("resend")}
    </Button>
  ) : null;
  if (hasButton && !canCancel) return button;

  const menu = (
    <div className="relative justify-self-end max-md:col-start-3 max-md:row-start-1">
      {isBusy && !(hasButton && resendInvitation.isPending) ? (
        <Spinner className="text-muted-foreground pointer-events-none absolute inset-0 m-auto" />
      ) : null}
      <span
        className={cn(
          isBusy &&
            !(hasButton && resendInvitation.isPending) &&
            "[&_svg]:invisible",
        )}
      >
        <RowMenu name={invitation.email}>
          {canResend && !hasButton ? (
            <DropdownMenuItem onClick={resend} disabled={isBusy}>
              <Icons.MailPlus aria-hidden />
              {t("resend")}
            </DropdownMenuItem>
          ) : null}
          {canCancel ? (
            <DropdownMenuItem
              variant="destructive"
              onClick={() =>
                cancelInvitation.mutate({ invitationId: invitation.id })
              }
              disabled={isBusy}
            >
              <Icons.X aria-hidden />
              {t("organization:invitations.cancel.cta")}
            </DropdownMenuItem>
          ) : null}
        </RowMenu>
      </span>
    </div>
  );
  if (!button) return menu;
  return (
    <div className="flex items-center gap-1 max-md:contents">
      {button}
      {menu}
    </div>
  );
};

const TONES = {
  pending: "info",
  expired: "neutral",
  accepted: "success",
  canceled: "neutral",
  rejected: "neutral",
} satisfies Record<InvitationState, StatusDotTone>;

/** The word and the dot of where an invitation stands. One that is over is grey. */
export function InvitationStatusBadge({
  invitation,
}: {
  invitation: Invitation;
}) {
  const { t } = useTranslation("organization");
  const state = invitationState(invitation);
  return (
    <StatusDot
      tone={TONES[state]}
      className={
        TONES[state] === "neutral" ? "text-muted-foreground" : "text-foreground"
      }
    >
      {state === "expired"
        ? t("invitations.expiredTag")
        : t(`invitations.status.${state}`)}
    </StatusDot>
  );
}

/** With the time while it still counts, the day once it is over. */
export function expiryOf(invitation: Invitation, locale: string): string {
  return invitationState(invitation) === InvitationStatus.PENDING
    ? formatDateTime(invitation.expiresAt, locale)
    : formatDate(invitation.expiresAt, locale);
}

export const useColumns = (
  access: MemberAccess,
): ColumnDef<DataTableFeatures, Invitation>[] => {
  const { t, i18n } = useTranslation(["common", "organization"]);

  return [
    {
      id: "email",
      accessorKey: "email",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("email")} />
      ),
      cell: ({ row }) => (
        <div className="wrap-anywhere">
          <p className="font-medium">
            <LtrValue>{row.original.email}</LtrValue>
          </p>
          <p className="text-muted-foreground text-[0.8125rem] lg:hidden">
            {t(row.original.role)}
          </p>
        </div>
      ),
      enableHiding: false,
      meta: {
        placeholder: t("organization:invitations.search"),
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
      id: "status",
      accessorKey: "status",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("status")} />
      ),
      cell: ({ row }) => <InvitationStatusBadge invitation={row.original} />,
      meta: {
        label: t("status"),
        variant: "multiSelect",
        options: Object.values(InvitationStatus).map((status) => ({
          label: t(`organization:invitations.status.${status}`),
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
          <DataTableColumnHeader
            column={column}
            title={t("organization:invitations.expires")}
          />
        </div>
      ),
      cell: ({ row }) => (
        <div className="text-muted-foreground text-end tabular-nums max-lg:w-28 max-lg:text-balance max-lg:whitespace-normal">
          {expiryOf(row.original, i18n.language)}
        </div>
      ),
      meta: {
        label: t("organization:invitations.expires"),
        variant: "dateRange",
      },
      enableColumnFilter: true,
    },
    {
      id: "actions",
      // Named for screen readers (axe empty-table-header, #292).
      header: () => <span className="sr-only">{t("actions")}</span>,
      cell: ({ row }) => (
        <div className="-me-2 flex min-w-8 justify-end">
          <Actions invitation={row.original} access={access} />
        </div>
      ),
      enableHiding: false,
    },
  ];
};
