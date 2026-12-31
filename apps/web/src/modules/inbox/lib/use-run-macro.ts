"use client";

import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { inbox } from "./api";
import { notApplied, skipReasonOf } from "./automation";
import { automation } from "./automation-api";
import { useErrorMessage } from "./use-inbox-mutations";

/**
 * Runs a macro on a conversation (thread menu and command palette), then
 * refreshes the thread and lists. Actions that could not apply are named in
 * the toast with their reason. One macro at a time per conversation: the
 * running one is looked up by its key, not in this hook's own state, because
 * the menu unmounts on a click and the palette is a second caller (#1140).
 */
export function useRunMacro(organizationId: string, conversationId: string) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const message = useErrorMessage();
  const key = inbox.key(organizationId);
  const mutationKey = [
    ...automation.mutations.runMacro.mutationKey,
    organizationId,
    conversationId,
  ];
  const isRunning = useIsMutating({ mutationKey }) > 0;

  const { mutate } = useMutation({
    ...automation.mutations.runMacro,
    mutationKey,
    onSuccess: async (result) => {
      await Promise.all(
        ["conversations", "conversation", "messages", "counts"].map((part) =>
          queryClient.invalidateQueries({ queryKey: [...key, part] }),
        ),
      );
      const missed = notApplied(result.results);
      if (missed.length === 0) {
        toast.add({ title: t("automation.macros.ran"), type: "success" });
        return;
      }
      toast.add({
        title: t("automation.macros.ranPartial", {
          count: missed.length,
        }),
        description: missed
          .map(
            (r) =>
              `${t(`automation.actions.${r.type}`)}: ${t(
                `automation.skip.${skipReasonOf(r.code)}`,
              )}`,
          )
          .join(" · "),
        type: "warning",
      });
    },
    onError: (error) => {
      toast.add({ title: message(error), type: "error" });
    },
  });

  const run = (macroId: string) => {
    // Asked again here: two quick clicks come before the next render.
    if (queryClient.isMutating({ mutationKey }) > 0) return;
    mutate({ organizationId, macroId, conversationId });
  };

  return { run, isRunning };
}
