import {
  clearSession,
  getStore,
  readSession,
  SESSION_TTL_MS,
  sessionKey,
  writeSession,
} from "../../../../widget/src/session";

import type { StoredSession } from "../../../../widget/src/session";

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
  let visitorId = "";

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
      isForgotten = true;
    },
    /** Another tab started over from this same conversation. */
    isForgottenBy(event: StorageEvent): boolean {
      if (!current || event.newValue !== null) return false;
      if (event.key === null) return true;
      return (
        event.key === sessionKey(id) &&
        !!event.oldValue?.includes(JSON.stringify(current.conversationId))
      );
    },
    /** Names a new conversation's visitor; the token carries it afterwards. */
    visitorId(): string {
      visitorId ||= `vis_${window.crypto.randomUUID().replaceAll("-", "")}`;
      return visitorId;
    },
  };
}
