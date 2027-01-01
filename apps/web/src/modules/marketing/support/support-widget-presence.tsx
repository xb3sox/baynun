"use client";

import { useEffect } from "react";

/** The element widget.js mounts its launcher in (apps/web/widget/src/index.ts). */
const WIDGET_ROOT_ID = "baynun-widget-root";
/** Set by widget.js once it boots; later copies of the script then do nothing. */
const BOOT_FLAG = "__baynunWidget";
/** The script support-widget.tsx renders. */
const WIDGET_SRC = "/widget.js";
/** The first-visit consent card asks for the same corner of the window. */
const CONSENT_CARD = '[data-testid="consent-banner-root"]';

interface SupportWidgetPresenceProps {
  agentId: string;
  /** The page language, which the widget is shown in. */
  lang: string;
}

/**
 * widget.js boots once per document and stays loaded across client-side
 * navigation. While no page that embeds it is shown, or the consent card is
 * open, its root is taken out of the document, then put back as it was (open conversation included). A
 * language switch is a client-side navigation too, so a widget in the other
 * language is replaced instead.
 */
let shown = 0;
let parked: HTMLElement | null = null;
let observer: MutationObserver | null = null;

export const SupportWidgetPresence = ({
  agentId,
  lang,
}: SupportWidgetPresenceProps) => {
  useEffect(() => {
    shown += 1;
    const root = document.getElementById(WIDGET_ROOT_ID) ?? parked;
    parked = null;
    if (root) showIn(root, agentId, lang);
    // Not mounted yet: widget.js reads data-lang when it mounts the launcher.
    else latestScript()?.setAttribute("data-lang", lang);
    settle();
    // The launcher mounts when the browser is idle, maybe after the visitor
    // left, and the card comes and goes on its own.
    observer ??= new MutationObserver(settle);
    observer.observe(document.body, { childList: true });

    return () => {
      shown -= 1;
      // After the commit: the next page may show the widget too.
      queueMicrotask(settle);
    };
  }, [agentId, lang]);

  return null;
};

const showIn = (root: HTMLElement, agentId: string, lang: string) => {
  const mounted = root.shadowRoot
    ?.querySelector("[lang]")
    ?.getAttribute("lang");
  if (mounted && mounted !== lang) {
    relaunch(root, agentId, lang);
    return;
  }
  if (!root.isConnected) document.body.append(root);
};

/**
 * Replaces the widget with one in `lang`. React adds the page's script only
 * once (async scripts are keyed by src), so a fresh one is inserted here.
 */
const relaunch = (root: HTMLElement, agentId: string, lang: string) => {
  root.remove();
  // Closing the panel stops the old copy polling for replies.
  root.shadowRoot
    ?.querySelector<HTMLElement>('.launcher[aria-expanded="true"]')
    ?.click();
  Reflect.deleteProperty(window, BOOT_FLAG);

  const script = document.createElement("script");
  script.async = true;
  script.src = WIDGET_SRC;
  script.dataset.agentId = agentId;
  script.dataset.lang = lang;
  // Added by a nonced script: 'strict-dynamic' allows it (src/lib/security.ts).
  document.head.append(script);
};

/** The script the current widget booted, or will boot, from. */
const latestScript = () =>
  [
    ...document.querySelectorAll<HTMLScriptElement>(
      `script[src="${WIDGET_SRC}"]`,
    ),
  ].at(-1);

/** Takes the widget out of the document, or puts it back. */
const settle = () => {
  const root = document.getElementById(WIDGET_ROOT_ID);
  if (shown > 0 && !document.querySelector(CONSENT_CARD)) {
    if (!root && parked) document.body.append(parked);
    parked = null;
  } else if (root) {
    parked = root;
    root.remove();
  }
};
