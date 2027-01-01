"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";

import { missions } from "../lib/api";
import { useMissionErrorText } from "../lib/use-mission-error";

/** Asks first: a cancelled mission does not start again. */
export function CancelMissionDialog({
  organizationId,
  missionId,
  open,
  onOpenChange,
  onCancelled,
}: {
  organizationId: string;
  missionId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The control it was opened from is gone: put the focus somewhere. */
  onCancelled: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useMissionErrorText();
  const cancel = useMutation({
    ...missions.mutations.cancel,
    // Said in the dialog, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: () => {
      toast.add({ title: t("missions.cancelled"), type: "success" });
      onOpenChange(false);
      onCancelled();
    },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: missions.queries.all(organizationId),
      }),
  });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        cancel.reset();
        onOpenChange(next);
      }}
      title={t("missions.cancelTitle")}
      description={t("missions.cancelBody")}
      confirmLabel={t("missions.cancel")}
      cancelLabel={t("missions.keep")}
      destructive
      keepOpen
      pending={cancel.isPending}
      error={cancel.error ? errorText(cancel.error) : null}
      onConfirm={() => cancel.mutate({ organizationId, missionId })}
    />
  );
}
