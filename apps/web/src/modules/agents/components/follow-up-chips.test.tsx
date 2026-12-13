// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FollowUpChips } from "./follow-up-chips";

import type { Root } from "react-dom/client";

/** Issue #101: suggested follow-up replies under the hosted chat's answer. */
describe("FollowUpChips", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("renders a labelled group with one chip per suggestion", () => {
    act(() =>
      root.render(
        <FollowUpChips
          label="ردود مقترحة"
          suggestions={["كم السعر؟", "Do you deliver?"]}
          onPick={() => undefined}
        />,
      ),
    );
    const group = host.querySelector("[role=group]");
    expect(group?.getAttribute("aria-label")).toBe("ردود مقترحة");
    const chips = [...host.querySelectorAll("button")];
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "كم السعر؟",
      "Do you deliver?",
    ]);
    // Each chip picks its own direction (RTL and LTR side by side).
    expect(chips.every((chip) => chip.getAttribute("dir") === "auto")).toBe(
      true,
    );
    expect(chips.every((chip) => chip.getAttribute("type") === "button")).toBe(
      true,
    );
  });

  it("sends the clicked suggestion as the visitor's message", () => {
    const onPick = vi.fn<(text: string) => void>();
    act(() =>
      root.render(
        <FollowUpChips
          label="Suggested replies"
          suggestions={["Fridays?", "Parking?"]}
          onPick={onPick}
        />,
      ),
    );
    act(() => host.querySelectorAll("button")[1]?.click());
    expect(onPick).toHaveBeenCalledWith("Parking?");
  });

  it("renders nothing without suggestions", () => {
    act(() =>
      root.render(
        <FollowUpChips
          label="Suggested replies"
          suggestions={[]}
          onPick={() => undefined}
        />,
      ),
    );
    expect(host.innerHTML).toBe("");
  });
});
