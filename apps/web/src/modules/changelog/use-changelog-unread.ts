"use client";

import { useCallback, useSyncExternalStore } from "react";

import { changelogSeenKey, hasUnreadChangelog } from "./read-state";

const CHANGE_EVENT = "baynun:changelog-seen-change";

const subscribe = (onChange: () => void) => {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
};

const readSeenAt = (key: string) => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

/** No dot during server render: the read state lives in the browser. */
const serverSnapshot = () => false;

/**
 * Whether this user has changelog entries newer than their last visit, and
 * a callback that marks everything up to `latestAt` as read.
 */
export const useChangelogUnread = (userId: string, latestAt: string | null) => {
  const key = changelogSeenKey(userId);
  const isUnread = useSyncExternalStore(
    subscribe,
    () => hasUnreadChangelog(latestAt, readSeenAt(key)),
    serverSnapshot,
  );

  const markRead = useCallback(() => {
    if (!latestAt) return;
    try {
      window.localStorage.setItem(key, latestAt);
    } catch {
      // Storage blocked (private mode): the dot simply stays.
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, [key, latestAt]);

  return { isUnread, markRead };
};
