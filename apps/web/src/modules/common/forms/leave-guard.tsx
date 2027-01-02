"use client";

import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";

/** Links that keep the person on this page, or open beside it. */
function leavesPage(event: MouseEvent, link: HTMLAnchorElement) {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return false;
  }
  if (link.target && link.target !== "_self") return false;
  if (link.hasAttribute("download")) return false;
  const { origin, pathname } = window.location;
  return link.origin === origin && link.pathname !== pathname;
}

/** How each form with unsaved changes asks; the last one opened is on top. */
const asking: ((leave: () => void) => void)[] = [];

/** For code that moves the page itself: leaves now, or once they agree to. */
export const askBeforeLeaving = (leave: () => void) => {
  const ask = asking.at(-1);
  if (ask) ask(leave);
  else leave();
};

/**
 * Asks before unsaved changes are lost: on links inside the app, on Back where
 * the browser lets a page hold it, and with the browser's own question on
 * reload, close and other sites. Put one on the page that holds the form.
 * Code that moves the page goes through `askBeforeLeaving`.
 */
export function LeaveGuard({ isDirty }: { isDirty: boolean }) {
  const { t } = useTranslation("common");
  const router = useLocaleRouter();
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const isLeaving = useRef(false);

  useEffect(() => {
    if (!isDirty) return;
    const handleUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    const handleClick = (event: MouseEvent) => {
      const link =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[href]")
          : null;
      if (!link || !leavesPage(event, link)) return;
      event.preventDefault();
      event.stopPropagation();
      const href = link.href.slice(link.origin.length);
      setLeaving(() => () => router.push(href));
    };
    const handleNavigate = (event: NavigateEvent) => {
      if (event.navigationType !== "traverse" || !event.cancelable) return;
      if (isLeaving.current || !event.destination.sameDocument) return;
      if (new URL(event.destination.url).pathname === location.pathname) return;
      event.preventDefault();
      const { key } = event.destination;
      setLeaving(() => () => void window.navigation.traverseTo(key));
    };
    const ask = (leave: () => void) => setLeaving(() => leave);
    asking.push(ask);
    isLeaving.current = false;
    // Not in every browser yet; Back is then not held.
    const navigation = "navigation" in window ? window.navigation : null;
    navigation?.addEventListener("navigate", handleNavigate);
    window.addEventListener("beforeunload", handleUnload);
    // Capture: ahead of the router's own click handler.
    document.addEventListener("click", handleClick, true);
    return () => {
      asking.splice(asking.indexOf(ask), 1);
      window.removeEventListener("beforeunload", handleUnload);
      document.removeEventListener("click", handleClick, true);
      navigation?.removeEventListener("navigate", handleNavigate);
    };
  }, [isDirty, router]);

  return (
    <ConfirmDialog
      open={leaving !== null}
      onOpenChange={(open) => {
        if (!open) setLeaving(null);
      }}
      title={t("ui.leaveTitle")}
      description={t("ui.leaveDescription")}
      confirmLabel={t("ui.leave")}
      cancelLabel={t("ui.keepEditing")}
      destructive
      onConfirm={() => {
        isLeaving.current = true;
        leaving?.();
      }}
    />
  );
}
