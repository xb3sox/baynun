"use client";

import { useTranslation } from "@workspace/i18n";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink as Link } from "~/modules/common/turbo-link";

import { overflowActions } from "../lib/state";

import type { AppointmentAction } from "../lib/state";
import type { AppointmentSummary } from "../lib/types";

const ACTION_ICON = {
  confirm: Icons.CircleCheck,
  reschedule: Icons.Clock,
  reject: Icons.CircleX,
  cancel: Icons.Ban,
  complete: Icons.Check,
} satisfies Record<AppointmentAction, unknown>;

/** What else staff may do now; the row's own button is not repeated. */
export function AppointmentActionItems({
  appointment,
  now,
  isBusy,
  without,
  onAction,
}: {
  appointment: AppointmentSummary;
  now: number;
  isBusy: boolean;
  /** Has its own button beside the menu. */
  without?: AppointmentAction;
  onAction: (
    appointment: AppointmentSummary,
    action: AppointmentAction,
  ) => void;
}) {
  const { t } = useTranslation("dashboard");
  const actions = overflowActions(appointment, now).filter(
    (action) => action !== without,
  );
  if (actions.length === 0) return null;
  return (
    <>
      {actions.map((action) => {
        const Icon = ACTION_ICON[action];
        const isEnd = action === "reject" || action === "cancel";
        return (
          <DropdownMenuItem
            key={action}
            variant={isEnd ? "destructive" : "default"}
            disabled={isBusy}
            onClick={() => onAction(appointment, action)}
          >
            <Icon aria-hidden />
            {t(`appointments.actions.${action}`)}
          </DropdownMenuItem>
        );
      })}
      <DropdownMenuSeparator />
    </>
  );
}

export function OpenConversationItem({ href }: { href: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <DropdownMenuItem render={<Link href={href} />}>
      <Icons.MessageCircle aria-hidden />
      {t("appointments.openConversation")}
    </DropdownMenuItem>
  );
}

export function OpenContactItem({ href }: { href: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <DropdownMenuItem render={<Link href={href} />}>
      <Icons.UserRound aria-hidden />
      {t("appointments.openContact")}
    </DropdownMenuItem>
  );
}
