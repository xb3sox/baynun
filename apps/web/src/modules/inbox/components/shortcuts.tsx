"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";

import { resolveShortcut, SHORTCUTS } from "../lib/shortcuts";

import type { GlobalShortcutId } from "../lib/shortcuts";

type Announce = (message: string) => void;

const AnnounceContext = createContext<Announce>(() => undefined);

/** A polite live region the shortcuts report their result through. */
export function AnnouncerProvider({ children }: { children: React.ReactNode }) {
  const [message, setMessage] = useState("");
  const flip = useRef(false);
  const announce = useCallback<Announce>((next) => {
    // A trailing zero-width space makes a repeated message announce again.
    flip.current = !flip.current;
    setMessage(flip.current ? next : `${next}​`);
  }, []);
  return (
    <AnnounceContext.Provider value={announce}>
      {children}
      <div role="status" aria-live="polite" className="sr-only">
        {message}
      </div>
    </AnnounceContext.Provider>
  );
}

export const useAnnounce = () => useContext(AnnounceContext);

/** One key of a keyboard. It reads left to right in both languages. */
export function Key({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      dir="ltr"
      className={cn(
        "bg-muted rounded border px-1.5 py-0.5 text-center font-mono text-xs",
        className,
      )}
      {...props}
    />
  );
}

/** Anything that owns the keyboard while it is open: dialogs, menus, pickers (not toasts). */
const OVERLAY = [
  '[role="dialog"]:not([data-slot="toast"])',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
].join(", ");

/** The inbox shell marks itself with this attribute. */
export const INBOX_ROOT = "[data-inbox-root]";

/** A closed dialog or listbox may linger in the DOM, hidden: only count shown ones. */
function isOverlayOpen(): boolean {
  return Array.from(document.querySelectorAll<HTMLElement>(OVERLAY)).some(
    (el) => el.getClientRects().length > 0 && !el.closest("[hidden], [inert]"),
  );
}

type Handlers = Partial<Record<GlobalShortcutId, () => void>>;

/**
 * One document-level key listener per call. Only the shortcuts a caller has a
 * handler for are consumed; the rest pass through untouched.
 */
export function useInboxShortcuts(handlers: Handlers) {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  useEffect(() => {
    // The keys apply where the user last worked: focus or a click inside the
    // inbox, or a fresh page. A click on other parts of the dashboard turns
    // them off until the user is back in the inbox (WCAG 2.1.4).
    let inside = true;
    const track = (event: Event) => {
      const root = document.querySelector(INBOX_ROOT);
      inside = event.target instanceof Node && !!root?.contains(event.target);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const root = document.querySelector(INBOX_ROOT);
      const target = event.target as Node | null;
      const atPage =
        !target ||
        target === document.body ||
        target === document.documentElement;
      if (!(atPage ? inside : root?.contains(target))) return;
      const id = resolveShortcut(event, isOverlayOpen());
      const handler = id ? latest.current[id] : undefined;
      if (!handler) return;
      event.preventDefault();
      handler();
    };
    document.addEventListener("pointerdown", track, true);
    document.addEventListener("focusin", track, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", track, true);
      document.removeEventListener("focusin", track, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);
}

/** The `?` dialog: every shortcut and what it does. */
export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)]">
        <DialogHeader>
          <DialogTitle>{t("inbox.shortcuts.title")}</DialogTitle>
          <DialogDescription>
            {t("inbox.shortcuts.description")}
          </DialogDescription>
        </DialogHeader>
        <dl className="flex flex-col divide-y text-sm">
          {SHORTCUTS.map((shortcut) => (
            <div
              key={shortcut.id}
              className="flex items-center justify-between gap-4 py-2"
            >
              <dt>{t(`inbox.shortcuts.${shortcut.id}`)}</dt>
              <dd className="flex gap-1">
                {shortcut.keys.map((key) => (
                  <Key key={key} className="min-w-7">
                    {key}
                  </Key>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
