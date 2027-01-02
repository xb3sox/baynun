export interface TurnEntry {
  /** Server message id; absent on local, not yet stored copies. */
  id?: string;
  role: "user" | "assistant" | "human";
  /** For a stored reply: the visitor message it answers (null on older rows). */
  replyTo?: string | null;
}

/**
 * The stored answer to one visitor turn, identified by the id the server
 * returned for it (`X-Visitor-Message-Id`): the stored reply whose `replyTo`
 * is that id. Never matches by text or by position across another visitor
 * turn, so a question from another tab cannot stand in for this one. Older
 * replies without `replyTo` count only when they directly follow this turn
 * with no other stored visitor message in between. No id (an older server)
 * or no answer means the caller offers Retry.
 */
export function findAnswer<T extends TurnEntry>(
  transcript: readonly T[],
  visitorMessageId: string | null | undefined,
): T | undefined {
  if (!visitorMessageId) return undefined;
  const at = transcript.findIndex(
    (m) => m.id === visitorMessageId && m.role === "user",
  );
  if (at === -1) return undefined;
  const linked = transcript.find(
    (m) => m.id && m.role !== "user" && m.replyTo === visitorMessageId,
  );
  if (linked) return linked;
  const next = transcript
    .slice(at + 1)
    .find((m) => m.id && (m.role === "user" || m.replyTo == null));
  return next?.role === "user" ? undefined : next;
}

/**
 * Whether the server stored this visitor turn and anything after it. Then it
 * takes no retry: it was answered, or others were written since.
 */
export function isFollowed(
  transcript: readonly TurnEntry[],
  turn: TurnEntry,
): boolean {
  return (
    !!turn.id &&
    transcript.slice(transcript.indexOf(turn) + 1).some((m) => m.id)
  );
}
