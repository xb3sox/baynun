import * as z from "zod";

import {
  clearSession,
  getStore,
  readSession,
  SESSION_TTL_MS,
  sessionKey,
  writeSession,
} from "../../../../widget/src/session";

import type { StoredSession } from "../../../../widget/src/session";

const unsentSchema = z.object({
  key: z.string(),
  /** The words as the visitor has them now. */
  text: z.string(),
  /** The words that went out with the key. */
  sentText: z.string(),
});

/** What the tab keeps: a first message is known by its visitor and its key. */
const keptSchema = unsentSchema.extend({ visitorId: z.string() });

/** A message the business may not have, and the key it was sent with. */
export type UnsentMessage = z.infer<typeof unsentSchema>;

/**
 * The visitor's conversation on the hosted chat page (issue #1025), kept on
 * the device under the website widget's rules (widget/src/session.ts): the
 * conversation id is worth nothing without the signed visitor token next to
 * it, and both go after 30 idle days. One object per open chat: its own
 * conversation is in memory, and the device holds the last one saved.
 */
export function createHostedSession(agentId: string) {
  // Apart from the same agent's widget on this origin (the help pages).
  const id = `hosted_${agentId}`;
  const store = getStore();
  let current: StoredSession | null = readSession(store, id, Date.now());
  let isForgotten = false;
  const unsentKey = `baynun_unsent_${agentId}`;

  const readUnsent = (): z.infer<typeof keptSchema> | null => {
    try {
      const raw = window.sessionStorage.getItem(unsentKey);
      return raw ? keptSchema.parse(JSON.parse(raw)) : null;
    } catch {
      return null;
    }
  };
  let visitorId = readUnsent()?.visitorId ?? "";
  /** Names a new conversation's visitor; the token carries it afterwards. */
  const getVisitorId = () => {
    visitorId ||= `vis_${window.crypto.randomUUID().replaceAll("-", "")}`;
    return visitorId;
  };

  /** Kept for this tab only, so a reload does not lose it. */
  const keepUnsent = (message: UnsentMessage | null) => {
    if (isForgotten) return;
    try {
      if (message)
        window.sessionStorage.setItem(
          unsentKey,
          JSON.stringify({ ...message, visitorId: getVisitorId() }),
        );
      else window.sessionStorage.removeItem(unsentKey);
    } catch {
      // Storage is blocked or full: the message stays on screen only.
    }
  };

  const drop = () => {
    // Another tab may have stored a conversation of its own since.
    const stored = readSession(store, id, Date.now());
    if (!stored || stored.conversationId === current?.conversationId) {
      clearSession(store, id);
    }
    current = null;
  };

  return {
    get(): StoredSession | null {
      if (current && Date.now() - current.savedAt >= SESSION_TTL_MS) drop();
      return current;
    },
    save(conversationId: string, token: string) {
      // A reply still streaming when the visitor started over must not bring
      // the conversation back.
      if (isForgotten) return;
      current = writeSession(store, id, { conversationId, token }, Date.now());
    },
    /** The server refused the token: the next message starts afresh. */
    drop,
    /** The visitor started over: nothing of this chat is kept or saved. */
    forget() {
      drop();
      keepUnsent(null);
      isForgotten = true;
    },
    keepUnsent,
    unsent: readUnsent,
    /** Another tab started over from this same conversation. */
    isForgottenBy(event: StorageEvent): boolean {
      if (!current || event.newValue !== null) return false;
      if (event.key === null) return true;
      return (
        event.key === sessionKey(id) &&
        !!event.oldValue?.includes(JSON.stringify(current.conversationId))
      );
    },
    visitorId: getVisitorId,
  };
}
