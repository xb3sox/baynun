"use client";

import { useLayoutEffect, useRef } from "react";

interface FocusedControl {
  readonly element: HTMLElement;
  readonly rowId: string;
  /** Which of the row's controls it was. */
  readonly key: string | undefined;
}

/** A row's controls by name; its "..." button is the one that opens a menu. */
export function findControl(
  row: HTMLElement,
  key: string,
): HTMLElement | undefined {
  return (
    Array.from(row.querySelectorAll<HTMLElement>("[data-focus-key]")).find(
      (element) => element.dataset.focusKey === key,
    ) ??
    (key === "overflow"
      ? (row.querySelector<HTMLElement>("[aria-haspopup=menu]") ?? undefined)
      : undefined)
  );
}

/**
 * A row that changes group (its time passed, or an action moved it) is drawn
 * anew under another heading, which drops the focus. It goes to the same
 * control of the same row, else to the row's link, else to `fallback`: the
 * button of the folded group the row went into.
 */
export function useKeptFocus(
  groups: readonly unknown[],
  fallback: () => HTMLElement | null,
) {
  const focused = useRef<FocusedControl>(undefined);
  useLayoutEffect(() => {
    const last = focused.current;
    if (
      groups.length === 0 ||
      !last ||
      last.element.isConnected ||
      document.activeElement !== document.body
    ) {
      return;
    }
    focused.current = undefined;
    const row = document.querySelector<HTMLElement>(
      `[data-appointment-id="${CSS.escape(last.rowId)}"]`,
    );
    const control = row && last.key ? findControl(row, last.key) : undefined;
    (control ?? row?.querySelector("a") ?? fallback())?.focus();
  }, [groups, fallback]);

  return {
    onFocusCapture: (event: React.FocusEvent<HTMLElement>) => {
      const element = event.target;
      const row = element.closest<HTMLElement>("[data-appointment-id]");
      const rowId = row?.dataset.appointmentId;
      focused.current = rowId
        ? {
            element,
            rowId,
            key:
              element.dataset.focusKey ??
              (element.getAttribute("aria-haspopup") === "menu"
                ? "overflow"
                : undefined),
          }
        : undefined;
    },
    onBlurCapture: () => {
      // Focus that leaves on purpose (a click elsewhere) leaves the element in
      // place; only a removed element is worth restoring.
      if (focused.current?.element.isConnected) focused.current = undefined;
    },
  };
}
