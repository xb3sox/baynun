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
  for (const m of transcript.slice(at + 1)) {
    if (!m.id) continue;
    if (m.role === "user") return undefined;
    if (m.replyTo == null) return m;
  }
  return undefined;
}

/**
 * Retry of a turn the server already stored (its stream broke): the id it is
 * answered by, never stored again, and its stored copy on screen if the
 * history read brought one. Unstored, or no live session: sent afresh.
 */
export function storedRetry<T extends TurnEntry>(
  transcript: readonly T[],
  storedId: string | undefined,
  hasSession: boolean,
): { id?: string; copy?: T } {
  if (!storedId || !hasSession) return {};
  const copy = transcript.find((m) => m.id === storedId && m.role === "user");
  return copy ? { id: storedId, copy } : { id: storedId };
}
