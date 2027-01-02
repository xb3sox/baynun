"use client";

import { useEffect, useRef, useState } from "react";

import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";

/**
 * The editor lives in the address (`?flow=`), so Back and the Flows tab leave
 * it without leaving the path, which `LeaveGuard` lets through. This holds
 * those two while there is unsaved work.
 */
export function useUnsavedFlow(isDirty: boolean) {
  const router = useLocaleRouter();
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const isLeaving = useRef(false);

  useEffect(() => {
    if (!isDirty) return;
    const isThisPage = (url: URL) =>
      url.pathname === location.pathname && url.search !== location.search;
    const handleClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      const link =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[href]")
          : null;
      if (!link || link.target === "_blank") return;
      const url = new URL(link.href);
      if (url.origin !== location.origin || !isThisPage(url)) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaving(() => () => router.push(url.pathname + url.search));
    };
    const handleNavigate = (event: NavigateEvent) => {
      if (event.navigationType !== "traverse" || !event.cancelable) return;
      if (isLeaving.current || !event.destination.sameDocument) return;
      if (!isThisPage(new URL(event.destination.url))) return;
      event.preventDefault();
      const { key } = event.destination;
      setLeaving(() => () => void window.navigation.traverseTo(key));
    };
    isLeaving.current = false;
    const navigation = "navigation" in window ? window.navigation : null;
    navigation?.addEventListener("navigate", handleNavigate);
    document.addEventListener("click", handleClick, true);
    return () => {
      document.removeEventListener("click", handleClick, true);
      navigation?.removeEventListener("navigate", handleNavigate);
    };
  }, [isDirty, router]);

  return {
    isAsking: leaving !== null,
    /** Runs `leave` at once, or after the person agrees to lose the work. */
    ask: (leave: () => void) => {
      if (isDirty) setLeaving(() => leave);
      else leave();
    },
    stay: () => setLeaving(null),
    leave: () => {
      isLeaving.current = true;
      leaving?.();
      setLeaving(null);
    },
  };
}
