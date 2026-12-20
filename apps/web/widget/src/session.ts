/** The visitor's conversation for one agent, as issued by the chat stream headers. */
export interface StoredSession {
  conversationId: string;
  token: string;
  savedAt: number;
}

export type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Idle conversations are dropped after 30 days; the server keeps the transcript. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Key prefixes are versioned ids, not branding (audit BASE-20): renaming them
// would orphan every stored visitor session.
const sessionKey = (agentId: string) => `wasil_session_${agentId}`;
const legacyConvKey = (agentId: string) => `wasil_conv_${agentId}`;
const legacyTokenKey = (agentId: string) => `wasil_tok_${agentId}`;
const visitorKey = (agentId: string) => `wasil_vis_${agentId}`;

const isText = (value: unknown, max = 512): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

/** localStorage, or null where it is blocked (sandboxed iframes, privacy modes). */
export function getStore(): KeyValueStore | null {
  try {
    const store = window.localStorage;
    const probe = "baynun_probe";
    store.setItem(probe, "1");
    store.removeItem(probe);
    return store;
  } catch {
    return null;
  }
}

export function clearSession(store: KeyValueStore | null, agentId: string) {
  try {
    store?.removeItem(sessionKey(agentId));
    store?.removeItem(legacyConvKey(agentId));
    store?.removeItem(legacyTokenKey(agentId));
  } catch {
    // Storage became unavailable: nothing to clear.
  }
}

export function writeSession(
  store: KeyValueStore | null,
  agentId: string,
  session: { conversationId: string; token: string },
  now: number,
): StoredSession | null {
  if (!isText(session.conversationId, 128) || !isText(session.token)) {
    return null;
  }
  const saved = { ...session, savedAt: now };
  try {
    store?.setItem(sessionKey(agentId), JSON.stringify(saved));
  } catch {
    // Quota or privacy mode: keep the session in memory only.
  }
  return saved;
}

/** Reads the stored session; expired or malformed entries are cleared. Migrates the pre-v2 two-key format. */
export function readSession(
  store: KeyValueStore | null,
  agentId: string,
  now: number,
): StoredSession | null {
  if (!store) return null;
  try {
    const raw = store.getItem(sessionKey(agentId));
    if (raw === null) {
      const conversationId = store.getItem(legacyConvKey(agentId));
      const token = store.getItem(legacyTokenKey(agentId));
      if (!conversationId || !token) return null;
      clearSession(store, agentId);
      return writeSession(store, agentId, { conversationId, token }, now);
    }
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      "conversationId" in parsed &&
      "token" in parsed &&
      "savedAt" in parsed &&
      isText(parsed.conversationId, 128) &&
      isText(parsed.token) &&
      typeof parsed.savedAt === "number" &&
      parsed.savedAt <= now &&
      now - parsed.savedAt < SESSION_TTL_MS
    ) {
      return {
        conversationId: parsed.conversationId,
        token: parsed.token,
        savedAt: parsed.savedAt,
      };
    }
  } catch {
    // Malformed JSON: fall through and clear it.
  }
  clearSession(store, agentId);
  return null;
}

/** Stable anonymous id per agent; the server binds it into the visitor token. */
export function getVisitorId(
  store: KeyValueStore | null,
  agentId: string,
  random: () => string,
): string {
  try {
    const existing = store?.getItem(visitorKey(agentId));
    if (existing && /^vis_[a-z0-9]{8,64}$/.test(existing)) return existing;
    const created = `vis_${random()}`;
    store?.setItem(visitorKey(agentId), created);
    return created;
  } catch {
    return `vis_${random()}`;
  }
}
