// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InteractiveChoices } from "./interactive-choices";

import type { Root } from "react-dom/client";

/**
 * Issue #510: the hosted page shows a reply's choices under it: quick
 * reply buttons, or the AI's list or product cards. A tap sends the label
 * as the visitor's message.
 */
describe("InteractiveChoices", () => {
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

  const labels = { label: "ردود سريعة", viewLabel: "عرض التفاصيل" };

  it("renders quick replies as buttons, each in its own direction", () => {
    const onPick = vi.fn<(text: string) => void>();
    act(() =>
      root.render(
        <InteractiveChoices
          {...labels}
          buttons={[
            { id: "c1", label: "نعم" },
            { id: "c2", label: "Not now" },
          ]}
          interactive={null}
          onPick={onPick}
        />,
      ),
    );
    const group = host.querySelector("[role=group]");
    expect(group?.getAttribute("aria-label")).toBe("ردود سريعة");
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["نعم", "Not now"]);
    expect(buttons.every((b) => b.getAttribute("dir") === "auto")).toBe(true);
    act(() => buttons[1]?.click());
    expect(onPick).toHaveBeenCalledWith("Not now");
  });

  it("renders a list instead of the buttons, with each row's second line", () => {
    const onPick = vi.fn<(text: string) => void>();
    act(() =>
      root.render(
        <InteractiveChoices
          {...labels}
          buttons={[{ id: "c1", label: "الرياض - العليا" }]}
          interactive={{
            type: "list",
            items: [
              { id: "c1", label: "الرياض - العليا", description: "٩ص - ١١م" },
            ],
          }}
          onPick={onPick}
        />,
      ),
    );
    const rows = [...host.querySelectorAll("button")];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toBe("الرياض - العليا٩ص - ١١م");
    expect(rows[0]?.getAttribute("dir")).toBe("auto");
    act(() => rows[0]?.click());
    expect(onPick).toHaveBeenCalledWith("الرياض - العليا");
  });

  it("renders cards with an image, price and a link to the page", () => {
    const onPick = vi.fn<(text: string) => void>();
    act(() =>
      root.render(
        <InteractiveChoices
          {...labels}
          buttons={[]}
          interactive={{
            type: "cards",
            items: [
              {
                id: "c1",
                label: "مصباح مكتب",
                price: "120 ر.س",
                imageUrl: "https://cdn.example.com/lamp.png",
                url: "https://shop.example.com/p/lamp",
              },
              { id: "c2", label: "Floor lamp" },
            ],
          }}
          onPick={onPick}
        />,
      ),
    );
    const cards = [...host.querySelectorAll("[role=listitem]")];
    expect(cards).toHaveLength(2);
    const img = cards[0]?.querySelector("img");
    expect(img?.getAttribute("src")).toBe("https://cdn.example.com/lamp.png");
    expect(img?.getAttribute("alt")).toBe("");
    expect(img?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(cards[0]?.textContent).toContain("120 ر.س");
    const link = cards[0]?.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://shop.example.com/p/lamp");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link?.getAttribute("aria-label")).toBe("عرض التفاصيل: مصباح مكتب");
    expect(cards[1]?.querySelector("img")).toBeNull();
    expect(cards[1]?.querySelector("a")).toBeNull();
    act(() => cards[1]?.querySelector("button")?.click());
    expect(onPick).toHaveBeenCalledWith("Floor lamp");
    // An image that does not load (gone, or refused) leaves no broken icon.
    act(() => {
      img?.dispatchEvent(new Event("error"));
    });
    expect(cards[0]?.querySelector("img")).toBeNull();
    expect(cards[0]?.textContent).toContain("مصباح مكتب");
  });

  it("renders nothing without choices", () => {
    act(() =>
      root.render(
        <InteractiveChoices
          {...labels}
          buttons={[]}
          interactive={null}
          onPick={() => undefined}
        />,
      ),
    );
    expect(host.innerHTML).toBe("");
  });
});
