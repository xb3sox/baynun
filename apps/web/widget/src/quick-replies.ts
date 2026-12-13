/**
 * Quick replies of a flow reply (issue #494): the buttons under the latest
 * message. Tapping one sends its label as the visitor's message.
 */
export interface QuickReply {
  id: string;
  label: string;
}

/** The server's `buttons` field, malformed entries dropped. */
export function quickRepliesOf(value: unknown): QuickReply[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!item || typeof item !== "object") return [];
    const { id, label } = item as { id?: unknown; label?: unknown };
    return typeof id === "string" && typeof label === "string" && label.trim()
      ? [{ id, label: label.trim() }]
      : [];
  });
}

/** Buttons shown now: only the last message's, and only an AI reply's. */
export function currentQuickReplies(
  messages: ReadonlyArray<{ role: string; buttons?: QuickReply[] }>,
): QuickReply[] {
  const last = messages[messages.length - 1];
  return last?.role === "assistant" ? (last.buttons ?? []) : [];
}
