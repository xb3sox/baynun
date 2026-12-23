// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Table } from "@workspace/ui-web/table";

const CAPTION = "Team";

let resize = () => {};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    vi.fn<(callback: () => void) => object>(function (callback) {
      resize = callback;
      return { observe: () => {}, disconnect: () => {} };
    }),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** Renders a table and lays it out: content width in a 300 px container. */
const layOut = (contentWidth: number) => {
  const container = host.querySelector("[data-slot='table-container']");
  if (!container) throw new Error("no table container");
  Object.defineProperty(container, "clientWidth", {
    configurable: true,
    value: 300,
  });
  Object.defineProperty(container, "scrollWidth", {
    configurable: true,
    value: contentWidth,
  });
  act(() => resize());
  return container;
};

it("a table takes focus only while it is wider than its container", () => {
  act(() =>
    root.render(
      <Table>
        <caption>{CAPTION}</caption>
      </Table>,
    ),
  );

  const container = layOut(700);
  expect(container.getAttribute("tabindex")).toBe("0");
  expect(container.getAttribute("role")).toBe("region");
  expect(container.getAttribute("aria-label")).toBe(CAPTION);

  layOut(300);
  expect(container.hasAttribute("tabindex")).toBe(false);
  expect(container.hasAttribute("role")).toBe(false);
});

it("a table without a caption is no unnamed region", () => {
  act(() => root.render(<Table />));
  const container = layOut(700);
  expect(container.getAttribute("tabindex")).toBe("0");
  expect(container.hasAttribute("role")).toBe(false);
});
