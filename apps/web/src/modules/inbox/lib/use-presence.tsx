"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { announcePresence, presenceStreamUrl } from "./api";
import {
  applyPresenceEvent,
  parsePresenceEvent,
  PRESENCE_HEARTBEAT_MS,
  presenceFromSnapshot,
  presenceIn,
  TYPING_THROTTLE_MS,
} from "./presence";

import type { ConversationPresence, PresenceMap } from "./presence";

/** Re-render this often while anyone is present, so stale entries fade. */
const TICK_MS = 2_000;

interface PresenceValue {
  map: PresenceMap;
  now: number;
  selfId: string | undefined;
}

const PresenceContext = createContext<PresenceValue | null>(null);

/**
 * Opens the workspace's presence stream (issue #517) for everything inside:
 * the conversation list and the open thread read who else is where.
 * EventSource reconnects by itself; each new stream starts with a snapshot.
 */
export function PresenceProvider({
  organizationId,
  currentUserId,
  children,
}: {
  organizationId: string;
  currentUserId: string | undefined;
  children: React.ReactNode;
}) {
  const [map, setMap] = useState<PresenceMap>(() => new Map());
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const source = new EventSource(presenceStreamUrl(organizationId), {
      withCredentials: true,
    });
    const onSnapshot = (event: MessageEvent<string>) => {
      const at = Date.now();
      setMap(presenceFromSnapshot(event.data, at));
      setNow(at);
    };
    const onPresence = (event: MessageEvent<string>) => {
      const parsed = parsePresenceEvent(event.data);
      if (!parsed) return;
      const at = Date.now();
      setMap((current) => applyPresenceEvent(current, parsed, at));
      setNow(at);
    };
    source.addEventListener("snapshot", onSnapshot);
    source.addEventListener("presence", onPresence);
    return () => source.close();
  }, [organizationId]);

  const isEmpty = map.size === 0;
  useEffect(() => {
    if (isEmpty) return;
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [isEmpty]);

  const value = useMemo(
    () => ({ map, now, selfId: currentUserId }),
    [map, now, currentUserId],
  );
  return <PresenceContext value={value}>{children}</PresenceContext>;
}

const NOBODY: ConversationPresence = { viewing: [], typing: [] };

/** Who else views or types in one conversation (nobody outside a provider). */
export function useConversationPresence(
  conversationId: string,
): ConversationPresence {
  const value = useContext(PresenceContext);
  return useMemo(
    () =>
      value
        ? presenceIn(value.map, conversationId, value.selfId, value.now)
        : NOBODY,
    [value, conversationId],
  );
}

/**
 * Announces this user in an open conversation: viewing on open and on a
 * heartbeat while the tab is visible, left when it closes. Returns the
 * callback the composer calls on each keystroke (throttled).
 */
export function usePresenceAnnouncer(
  organizationId: string,
  conversationId: string,
): () => void {
  const lastKeystroke = useRef(0);
  const lastTypingSent = useRef(0);

  useEffect(() => {
    const beat = () => {
      if (document.visibilityState !== "visible") return;
      const typing = Date.now() - lastKeystroke.current < TYPING_THROTTLE_MS;
      void announcePresence(
        organizationId,
        conversationId,
        typing ? "typing" : "viewing",
      );
    };
    const leave = () =>
      void announcePresence(organizationId, conversationId, "left", {
        keepalive: true,
      });
    beat();
    const timer = window.setInterval(beat, PRESENCE_HEARTBEAT_MS);
    document.addEventListener("visibilitychange", beat);
    window.addEventListener("pagehide", leave);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", beat);
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [organizationId, conversationId]);

  return useCallback(() => {
    const at = Date.now();
    lastKeystroke.current = at;
    if (at - lastTypingSent.current < TYPING_THROTTLE_MS) return;
    lastTypingSent.current = at;
    void announcePresence(organizationId, conversationId, "typing");
  }, [organizationId, conversationId]);
}
