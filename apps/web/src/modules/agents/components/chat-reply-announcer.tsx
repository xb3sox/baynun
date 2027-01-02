"use client";

import { useState } from "react";

import { withoutCitations } from "../lib/hosted-chat";

import type { UIMessage } from "ai";

/**
 * Screen readers hear a streamed reply once, when it is complete, instead
 * of every token. The message list itself must not be a live region.
 */
export function ChatReplyAnnouncer({
  reply,
  isStreaming,
  hasError = false,
}: {
  /** The latest assistant reply, from {@link lastReply}. */
  reply: ChatReply | undefined;
  isStreaming: boolean;
  /** The turn failed: the last reply is an old one, so stay quiet. */
  hasError?: boolean;
}) {
  const [wasStreaming, setWasStreaming] = useState(isStreaming);
  // Reply that was last when the turn started; only a newer one is announced.
  const [replyIdAtStart, setReplyIdAtStart] = useState<string | undefined>(
    reply?.id,
  );
  const [announcement, setAnnouncement] = useState<ChatReply | undefined>();

  if (wasStreaming !== isStreaming) {
    setWasStreaming(isStreaming);
    if (isStreaming) {
      setReplyIdAtStart(reply?.id);
    } else if (!hasError && reply && reply.id !== replyIdAtStart) {
      setAnnouncement({ id: reply.id, text: toSpokenText(reply.text) });
    }
  }

  return (
    <p className="sr-only" aria-live="polite" aria-atomic="true">
      {/* Keyed by reply id: a new node is announced even when the text repeats. */}
      {announcement && <span key={announcement.id}>{announcement.text}</span>}
    </p>
  );
}

export interface ChatReply {
  id: string;
  text: string;
}

/** The last assistant message, for {@link ChatReplyAnnouncer}. */
export function lastReply(messages: UIMessage[]): ChatReply | undefined {
  const reply = messages.findLast((message) => message.role === "assistant");
  if (!reply) return undefined;
  const text = reply.parts
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
  return { id: reply.id, text };
}

/** Drops markdown markers a screen reader would read out loud. */
function toSpokenText(markdown: string): string {
  return withoutCitations(markdown)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`#>~|]+/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
