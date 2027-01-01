"use client";

import { useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { RecordLink } from "@workspace/ui-web/record-list";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { isolate } from "~/modules/common/records/format";

import { automation } from "../../lib/automation-api";

import type { AutomationAction } from "../../lib/automation";

/** Reads the workspace's rules and macros again after a change. */
export function useRefreshAutomation(organizationId: string) {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: automation.key(organizationId) });
}

/** "Assign to team, Add label" */
export function useActionNames() {
  const { t, i18n } = useTranslation("dashboard");
  return (actions: readonly Pick<AutomationAction, "type">[]) =>
    actions
      .map(({ type }) => t(`automation.actions.${type}`))
      .join(i18n.language === "ar" ? "، " : ", ");
}

export function NewButton({
  children,
  onClick,
}: {
  readonly children: React.ReactNode;
  readonly onClick: () => void;
}) {
  return (
    <Button type="button" className="max-sm:w-full" onClick={onClick}>
      <Icons.Plus aria-hidden />
      {children}
    </Button>
  );
}

/** A rule's or macro's name. The whole row opens its editor. */
export function EditLink({
  name,
  onClick,
}: {
  readonly name: string;
  readonly onClick: () => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <RecordLink
      aria-label={`${t("automation.edit")}: ${isolate(name)}`}
      render={
        <button type="button" aria-haspopup="dialog" onClick={onClick}>
          <bdi>{name}</bdi>
        </button>
      }
    />
  );
}

export function DeleteDialog({
  name,
  description,
  isOpen,
  isPending,
  error,
  onClose,
  onConfirm,
}: {
  readonly name: string;
  readonly description: string;
  readonly isOpen: boolean;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <ConfirmDialog
      open={isOpen}
      onOpenChange={(open) => !open && onClose()}
      title={t("automation.confirmDelete", { name: isolate(name) })}
      description={description}
      confirmLabel={t("automation.delete")}
      destructive
      keepOpen
      pending={isPending}
      error={error}
      onConfirm={onConfirm}
    />
  );
}
