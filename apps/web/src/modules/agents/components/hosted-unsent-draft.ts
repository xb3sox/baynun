import { useEffect, useRef } from "react";

import { isMessageKey, isStoredAs, messageText } from "../lib/hosted-chat";

import type { UnsentMessage } from "../lib/hosted-session";
import type { HostedSession } from "./hosted-conversation";
import type { UIMessage } from "ai";

/**
 * A message the business does not have yet outlives a reload of the page: its
 * words come back to the message box. Returns the box's change handler.
 */
export function useUnsentDraft({
  session,
  messages,
  isHistoryPending,
  setDraft,
}: {
  session: HostedSession;
  messages: UIMessage[];
  /** The saved conversation is still being read. */
  isHistoryPending: boolean;
  setDraft: (change: (draft: string) => string) => void;
}) {
  /** Words put back in the box and not sent since. */
  const restored = useRef<UnsentMessage | null>(null);
  const isChecked = useRef(false);

  useEffect(() => {
    if (isHistoryPending) return;
    const last = messages.at(-1);
    if (last?.role === "user" && isMessageKey(last.id)) {
      isChecked.current = true;
      restored.current = null;
      const text = messageText(last);
      session.keepUnsent({ key: last.id, text, sentText: text });
      return;
    }
    const kept = session.unsent();
    if (!kept) return;
    const hasArrived = messages.some((m) => isStoredAs(m, kept.key));
    if (!isChecked.current) {
      isChecked.current = true;
      if (!hasArrived) {
        restored.current = kept;
        setDraft((draft) => draft || kept.text);
        return;
      }
    }
    // Waiting in the box: it goes once it is sent, or had arrived after all.
    if (restored.current && !hasArrived) return;
    const { text } = kept;
    if (restored.current) setDraft((draft) => (draft === text ? "" : draft));
    restored.current = null;
    session.keepUnsent(null);
  }, [session, messages, isHistoryPending, setDraft]);

  return (text: string) => {
    setDraft(() => text);
    // Changed words in the box are the ones to bring back.
    if (!restored.current) return;
    restored.current = { ...restored.current, text };
    session.keepUnsent(text ? restored.current : null);
  };
}
