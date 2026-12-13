"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { toast } from "@workspace/ui-web/toast";

import { inbox } from "./api";
import { messagesToTranslate } from "./translation";
import { useErrorMessage } from "./use-inbox-mutations";

import type { InboxMessage } from "./types";

/**
 * Asks the API to translate the thread's customer messages into the
 * reader's language (issue #516) as they arrive, one batch at a time. Each
 * message is asked for once per open thread and language; after a refusal
 * (spend cap, feature switched off) the thread stops asking, so a closed
 * budget is never retried in a loop.
 */
export function useAutoTranslate({
  organizationId,
  conversationId,
  messages,
  language,
}: {
  organizationId: string;
  conversationId: string;
  messages: InboxMessage[];
  /** The reader's language while translation runs for them, else null. */
  language: string | null;
}) {
  const queryClient = useQueryClient();
  const message = useErrorMessage();
  const asked = useRef<{ language: string | null; ids: Set<string> }>({
    language: null,
    ids: new Set(),
  });
  const stopped = useRef(false);
  const { mutate, isPending } = useMutation({
    ...inbox.mutations.translate,
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: inbox.queries.messages(organizationId, conversationId)
          .queryKey,
      }),
    onError: (error) => {
      stopped.current = true;
      toast.add({ title: message(error), type: "error" });
    },
  });

  useEffect(() => {
    if (!language || isPending) return;
    // A new language starts over: other translations, a fresh chance.
    if (asked.current.language !== language) {
      asked.current = { language, ids: new Set() };
      stopped.current = false;
    }
    if (stopped.current) return;
    const messageIds = messagesToTranslate(messages, asked.current.ids);
    if (messageIds.length === 0) return;
    for (const id of messageIds) asked.current.ids.add(id);
    mutate({ organizationId, conversationId, messageIds });
  }, [language, isPending, messages, mutate, organizationId, conversationId]);
}
