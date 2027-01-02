"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/** The keys that open the search, as this computer names them. */
export const useShortcutLabel = () =>
  useSyncExternalStore(
    subscribe,
    () =>
      /mac|iphone|ipad/i.test(window.navigator.userAgent) ? "⌘K" : "Ctrl K",
    () => "Ctrl K",
  );
