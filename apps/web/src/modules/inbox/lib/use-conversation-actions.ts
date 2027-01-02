"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { inbox, InboxApiError } from "./api";
import { errorKeyFor, isReplyCollision } from "./state";

import type { HandoffAction } from "./api";

const DONE_KEY = {
  takeover: "takeover",
  "resume-ai": "resumeAi",
  resolve: "resolve",
  reopen: "reopen",
} as const satisfies Record<HandoffAction, string>;

/** Mutations for one open conversation, with translated error toasts. */
export function useConversationActions({
  organizationId,
  conversationId,
  currentUserId,
}: {
  organizationId: string;
  conversationId: string;
  /** Needed where a teammate can be picked, to say who was. */
  currentUserId?: string;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: [...inbox.key(organizationId), "conversations"],
      }),
      queryClient.invalidateQueries({
        queryKey: inbox.queries.counts(organizationId).queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: inbox.queries.conversation(organizationId, conversationId)
          .queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: inbox.queries.messages(organizationId, conversationId)
          .queryKey,
      }),
    ]);

  // A 409/404 means the screen was stale: show why, then catch up with the
  // server so the buttons match the real state again.
  const onError = (error: Error) => {
    const key = errorKeyFor(
      error instanceof InboxApiError
        ? { status: error.status, code: error.code }
        : {},
    );
    toast.add({ title: t(`inbox.${key}`), type: "error" });
    void refresh();
  };

  const action = useMutation({
    ...inbox.mutations.action,
    onSuccess: async (data, variables) => {
      queryClient.setQueryData(
        inbox.queries.conversation(organizationId, conversationId).queryKey,
        data,
      );
      toast.add({
        title: t(`inbox.actionDone.${DONE_KEY[variables.action]}`),
        // Also when the customer wrote just before the hand-back (#1254).
        ...(variables.action === "resume-ai" &&
        data.conversation.lastMessageUnanswered
          ? { description: t("inbox.handBack.stillOpen"), type: "warning" }
          : { type: "success" }),
      });
      await refresh();
    },
    onError,
  });

  const assign = useMutation({
    ...inbox.mutations.assign,
    onSuccess: async (data, { userId }) => {
      queryClient.setQueryData(
        inbox.queries.conversation(organizationId, conversationId).queryKey,
        data,
      );
      const { assignee } = data.conversation;
      const isSomeoneElse = !!currentUserId && userId !== currentUserId;
      const title =
        userId === null
          ? t("inbox.unassigned")
          : isSomeoneElse
            ? t("inbox.assignedTo", {
                name: assignee?.name || assignee?.email,
              })
            : t("inbox.actionDone.assignMe");
      toast.add({ title, type: "success" });
      await refresh();
    },
    onError,
  });

  const markRead = useMutation({
    ...inbox.mutations.markRead,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: [...inbox.key(organizationId), "conversations"],
        }),
        queryClient.invalidateQueries({
          queryKey: inbox.queries.conversation(organizationId, conversationId)
            .queryKey,
        }),
      ]);
    },
    // Read state is best-effort: a failure must not interrupt the agent.
    onError: () => undefined,
  });

  // The thread explains a reply collision itself (issue #517): no toast,
  // just show the other reply.
  const onSendError = (error: Error) => {
    if (error instanceof InboxApiError && isReplyCollision(error)) {
      void refresh();
      return;
    }
    onError(error);
  };

  const send = useMutation({
    ...inbox.mutations.send,
    onSuccess: async (_data, variables) => {
      if (variables.internal) {
        toast.add({ title: t("inbox.composer.noteAdded"), type: "success" });
      }
      await refresh();
    },
    onError: onSendError,
  });

  const retry = useMutation({
    ...inbox.mutations.retry,
    onSuccess: async () => {
      toast.add({ title: t("inbox.failure.retried"), type: "success" });
      await refresh();
    },
    onError,
  });

  const approveDraft = useMutation({
    ...inbox.mutations.approveEmailDraft,
    onSuccess: async () => {
      toast.add({ title: t("inbox.emailDraft.sent"), type: "success" });
      await refresh();
    },
    onError: onSendError,
  });

  const sendTemplate = useMutation({
    ...inbox.mutations.sendTemplate,
    onSuccess: async () => {
      toast.add({ title: t("inbox.template.sent"), type: "success" });
      await refresh();
    },
    onError: (error) => {
      // The template may have been edited or removed: reload the picker.
      void queryClient.invalidateQueries({
        queryKey: [...inbox.key(organizationId), "templates"],
      });
      onSendError(error);
    },
  });

  return {
    action,
    assign,
    markRead,
    send,
    retry,
    approveDraft,
    sendTemplate,
    refresh,
  };
}
