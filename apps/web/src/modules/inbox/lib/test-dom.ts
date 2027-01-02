import { act } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vitest";

import type { Root } from "react-dom/client";

/** The few steps the inbox tests take on a real page (jsdom). */

const mounted = new Set<{ root: Root; host: HTMLElement }>();

export async function mount(node: React.ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", function ResizeObserverStub() {
    return { observe: () => undefined, disconnect: () => undefined };
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  mounted.add({ root, host });
  const update = (next: React.ReactNode) =>
    act(async () => {
      root.render(next);
    });
  await update(node);
  return { host, update };
}

export async function unmountAll() {
  for (const { root, host } of mounted) {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  }
  mounted.clear();
  vi.unstubAllGlobals();
}

/** What a screen reader says for it: the label, or the text it can reach. */
export function nameOf(element: Element): string {
  const label = element.getAttribute("aria-label");
  if (label) return label;
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) return "";
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent?.trim() ?? "";
}

export function findButton(host: HTMLElement, name: string) {
  const button = [...host.querySelectorAll("button")].find(
    (candidate) => nameOf(candidate) === name,
  );
  if (!button) throw new Error(`No button named "${name}"`);
  return button;
}

export async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
  });
}

export async function type(field: HTMLTextAreaElement, value: string) {
  await act(async () => {
    // The prototype's setter, so React sees a new value.
    Reflect.set(HTMLTextAreaElement.prototype, "value", value, field);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

export async function fail(image: Element) {
  await act(async () => {
    image.dispatchEvent(new Event("error"));
  });
}
