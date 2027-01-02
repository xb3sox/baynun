"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { saveBlob } from "~/modules/common/save-blob";

import { inbox, InboxApiError } from "./api";
import { errorKeyFor } from "./state";

/** Translated message for a failed inbox call (409 conflicts keep their own text). */
export function useErrorMessage() {
  const { t } = useTranslation("dashboard");
  return (error: unknown) =>
    t(
      `inbox.${errorKeyFor(
        error instanceof InboxApiError
          ? { status: error.status, code: error.code }
          : {},
      )}`,
    );
}

const done = (title: string) => () => {
  toast.add({ title, type: "success" });
};

/**
 * Label, canned-reply, SLA policy, notification and export mutations of one
 * workspace.
 * Dialogs show a failure inline (`mutation.error`); the others toast it.
 */
export function useInboxMutations(organizationId: string) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const message = useErrorMessage();
  const key = inbox.key(organizationId);

  const refreshConversations = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: [...key, "conversations"] }),
      queryClient.invalidateQueries({ queryKey: [...key, "conversation"] }),
    ]);
  const refreshLabels = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: [...key, "labels"] }),
      refreshConversations(),
    ]);
  const refreshCanned = () =>
    queryClient.invalidateQueries({ queryKey: [...key, "canned"] });
  const refreshSla = () =>
    queryClient.invalidateQueries({ queryKey: [...key, "sla-policies"] });

  const toastError = (error: Error) =>
    toast.add({ title: message(error), type: "error" });

  const rateConversation = useMutation({
    ...inbox.mutations.rateConversation,
    onSuccess: async () => {
      await refreshConversations();
    },
    onError: toastError,
  });
  const flagConversation = useMutation({
    ...inbox.mutations.flagConversation,
    onSuccess: async (_data, { pinned, priority }) => {
      await refreshConversations();
      const title =
        pinned === undefined
          ? t("inbox.actionDone.priority", {
              priority: t(`inbox.sla.priorities.${priority ?? "normal"}`),
            })
          : t(pinned ? "inbox.actionDone.pin" : "inbox.actionDone.unpin");
      done(title)();
    },
    onError: toastError,
  });
  const addLabel = useMutation({
    ...inbox.mutations.addLabel,
    onSuccess: async () => {
      await refreshConversations();
    },
    onError: toastError,
  });
  const removeLabel = useMutation({
    ...inbox.mutations.removeLabel,
    onSuccess: async () => {
      await refreshConversations();
    },
    onError: toastError,
  });
  const createLabel = useMutation({
    ...inbox.mutations.createLabel,
    onSuccess: async () => {
      await refreshLabels();
      done(t("inbox.labels.created"))();
    },
    // Shown inline by the dialog; the shared handler would toast English.
    onError: () => undefined,
  });
  const updateLabel = useMutation({
    ...inbox.mutations.updateLabel,
    onSuccess: async () => {
      await refreshLabels();
      done(t("inbox.labels.updated"))();
    },
    // Shown inline by the dialog; the shared handler would toast English.
    onError: () => undefined,
  });
  const deleteLabel = useMutation({
    ...inbox.mutations.deleteLabel,
    onSuccess: async () => {
      await refreshLabels();
      done(t("inbox.labels.deleted"))();
    },
    // Shown inline by the dialog; the shared handler would toast English.
    onError: () => undefined,
  });
  const createCanned = useMutation({
    ...inbox.mutations.createCanned,
    onSuccess: async () => {
      await refreshCanned();
      done(t("inbox.canned.created"))();
    },
    // Shown inline by the dialog; the shared handler would toast English.
    onError: () => undefined,
  });
  const updateCanned = useMutation({
    ...inbox.mutations.updateCanned,
    onSuccess: async () => {
      await refreshCanned();
      done(t("inbox.canned.updated"))();
    },
    // Shown inline by the dialog; the shared handler would toast English.
    onError: () => undefined,
  });
  const deleteCanned = useMutation({
    ...inbox.mutations.deleteCanned,
    onSuccess: async () => {
      await refreshCanned();
      done(t("inbox.canned.deleted"))();
    },
    // Shown inline by the dialog; the shared handler would toast English.
    onError: () => undefined,
  });
  const createSlaPolicy = useMutation({
    ...inbox.mutations.createSlaPolicy,
    onSuccess: async () => {
      await refreshSla();
      done(t("inbox.sla.created"))();
    },
    // Shown inline by the dialog; the shared handler would toast English.
    onError: () => undefined,
  });
  const updateSlaPolicy = useMutation({
    ...inbox.mutations.updateSlaPolicy,
    onSuccess: async () => {
      await refreshSla();
      done(t("inbox.sla.updated"))();
    },
    // Shown inline by the dialog; the shared handler would toast English.
    onError: () => undefined,
  });
  const deleteSlaPolicy = useMutation({
    ...inbox.mutations.deleteSlaPolicy,
    onSuccess: async () => {
      await refreshSla();
      done(t("inbox.sla.deleted"))();
    },
    // Shown inline by the dialog; the shared handler would toast English.
    onError: () => undefined,
  });
  const markNotificationsRead = useMutation({
    ...inbox.mutations.markNotificationsRead,
    onSuccess: async (_data, variables) => {
      await queryClient.invalidateQueries({
        queryKey: [...key, "notifications"],
      });
      if (!variables.notificationId) {
        done(t("inbox.notifications.markedAll"))();
      }
    },
    onError: toastError,
  });
  const exportConversation = useMutation({
    ...inbox.mutations.exportConversation,
    onSuccess: async ({ blob, filename }) => {
      saveBlob(blob, filename);
      done(t("inbox.export.done"))();
    },
    // Shown inline by the dialog; the shared handler would toast English.
    onError: () => undefined,
  });

  return {
    rateConversation,
    flagConversation,
    addLabel,
    removeLabel,
    createLabel,
    updateLabel,
    deleteLabel,
    createCanned,
    updateCanned,
    deleteCanned,
    createSlaPolicy,
    updateSlaPolicy,
    deleteSlaPolicy,
    markNotificationsRead,
    exportConversation,
  };
}
