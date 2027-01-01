"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { errorKeyOf } from "~/modules/common/records/errors";

import { leads } from "./api";
import { hasDetails } from "./draft";

/** Updates one lead, with a translated toast for success and failure. */
export function useLeadUpdate(organizationId: string) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();

  const refresh = (leadId: string) =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: [...leads.key(organizationId), "list"],
      }),
      queryClient.invalidateQueries({
        queryKey: leads.queries.detail(organizationId, leadId).queryKey,
      }),
    ]);

  return useMutation({
    ...leads.mutations.update,
    onSuccess: async (data, { leadId, patch }) => {
      queryClient.setQueryData(
        leads.queries.detail(organizationId, leadId).queryKey,
        data.lead,
      );
      const done = patch.status
        ? t("leads.updated.status", {
            status: t(`leads.status.${patch.status}`),
          })
        : hasDetails(patch)
          ? t("leads.updated.details")
          : "notes" in patch
            ? t("leads.updated.notes")
            : t("leads.updated.assignee");
      toast.add({ title: done, type: "success" });
      await refresh(leadId);
    },
    // A stale screen (409/404) or a rejected value: say why, then catch up.
    onError: (error, { leadId }) => {
      toast.add({ title: t(`records.${errorKeyOf(error)}`), type: "error" });
      void refresh(leadId);
    },
  });
}
