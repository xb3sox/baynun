// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LoadMore } from "./load-more";

import type { Root } from "react-dom/client";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

let root: Root;
let box: HTMLDivElement;
beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

const fetchNextPage = vi.fn<() => Promise<never>>();
const show = (
  rows: number,
  state: { isBusy?: boolean; isLast?: boolean; hasFailed?: boolean },
) =>
  act(async () =>
    root.render(
      <>
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} data-lead-id={`l${index}`}>
            <a href="#lead">{`Lead ${index}`}</a>
          </div>
        ))}
        <LoadMore
          shown={rows}
          query={{
            fetchNextPage,
            hasNextPage: !state.isLast,
            isFetchingNextPage: Boolean(state.isBusy),
            isFetchNextPageError: Boolean(state.hasFailed),
          }}
        />
      </>,
    ),
  );

/** Presses "Load more", and lets the last page come in. */
const pressWith = async (detail: number, meanwhile?: () => void) => {
  await show(2, {});
  const button = box.querySelector("button");
  button?.focus();
  await act(async () => {
    button?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
  });
  expect(fetchNextPage).toHaveBeenCalled();
  await show(2, { isBusy: true });
  expect(document.activeElement).toBe(button);
  meanwhile?.();
  await show(4, { isLast: true });
  expect(box.querySelector("button")).toBeNull();
};

describe("loading more leads", () => {
  it("says what failed and what to do, and keeps the button", async () => {
    await show(2, { hasFailed: true });
    const alert = box.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe("leads.listErrorloadError.fix");
    expect(box.querySelector("button")?.textContent).toBe("records.retry");
  });

  it("hands the keyboard to the first new row of the last page", async () => {
    await pressWith(0);
    expect(document.activeElement?.textContent).toBe("Lead 2");
  });

  it("leaves a keyboard that has moved on where it is", async () => {
    await pressWith(0, () => box.querySelector("a")?.focus());
    expect(document.activeElement?.textContent).toBe("Lead 0");
  });

  it("moves nothing for a mouse", async () => {
    await pressWith(1);
    expect(document.activeElement).toBe(document.body);
  });
});
