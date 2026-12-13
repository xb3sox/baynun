// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { choicesOf, currentChoices, fillChoices } from "./choices";

/**
 * Issue #510: an AI reply's list or product cards under the newest
 * message. A tap sends the choice's label as the visitor's message.
 */

const CARDS = {
  type: "cards",
  items: [
    {
      id: "c1",
      label: "مصباح مكتب",
      price: "120 ر.س",
      description: "إضاءة دافئة",
      imageUrl: "https://cdn.example.com/lamp.png",
      url: "https://shop.example.com/p/lamp",
    },
    { id: "c2", label: "Floor lamp", imageUrl: "javascript:alert(1)" },
  ],
};

const LABELS = { group: "ردود سريعة", view: "عرض التفاصيل" };

describe("choicesOf", () => {
  it("keeps a well-formed list or cards, malformed entries dropped", () => {
    expect(
      choicesOf({
        type: "list",
        items: [
          { id: "c1", label: " Riyadh ", description: "9 to 11" },
          { id: "c2", label: "" },
          { id: 3, label: "Jeddah" },
          null,
        ],
      }),
    ).toEqual({
      type: "list",
      items: [{ id: "c1", label: "Riyadh", description: "9 to 11" }],
    });
    // Only https links and images ever render.
    expect(choicesOf(CARDS)?.items[1]).toEqual({
      id: "c2",
      label: "Floor lamp",
    });
    expect(choicesOf({ type: "buttons", items: CARDS.items })).toBeNull();
    expect(choicesOf({ type: "list", items: [] })).toBeNull();
    expect(choicesOf(undefined)).toBeNull();
  });

  it("shows them under the last AI reply only, never during a turn", () => {
    const choices = choicesOf(CARDS);
    const reply = { role: "assistant", choices };
    expect(currentChoices([{ role: "user" }, reply], false)).toBe(choices);
    expect(currentChoices([reply], true)).toBeNull();
    expect(currentChoices([reply, { role: "user" }], false)).toBeNull();
    expect(currentChoices([{ role: "human", choices }], false)).toBeNull();
  });
});

describe("fillChoices", () => {
  it("renders a list: one button per row, each in its own direction", () => {
    const box = document.createElement("div");
    const onPick = vi.fn<(label: string) => void>();
    fillChoices(
      document,
      box,
      choicesOf({
        type: "list",
        items: [
          { id: "c1", label: "الرياض - العليا", description: "٩ص - ١١م" },
          { id: "c2", label: "Jeddah - Tahlia" },
        ],
      }),
      onPick,
      LABELS,
    );
    expect(box.hidden).toBe(false);
    expect(box.getAttribute("role")).toBe("group");
    expect(box.getAttribute("aria-label")).toBe("ردود سريعة");
    expect(box.className).toBe("picks list");
    const rows = [...box.querySelectorAll("button")];
    expect(rows.map((row) => row.textContent)).toEqual([
      "الرياض - العليا٩ص - ١١م",
      "Jeddah - Tahlia",
    ]);
    expect(rows.every((row) => row.getAttribute("dir") === "auto")).toBe(true);
    expect(rows.every((row) => row.type === "button")).toBe(true);
    rows[1]?.click();
    expect(onPick).toHaveBeenCalledWith("Jeddah - Tahlia");
  });

  it("renders cards with an https image, price and a link to the page", () => {
    const box = document.createElement("div");
    const onPick = vi.fn<(label: string) => void>();
    fillChoices(document, box, choicesOf(CARDS), onPick, LABELS);
    expect(box.className).toBe("picks cards");
    const cards = [...box.querySelectorAll(".card")];
    expect(cards).toHaveLength(2);
    const img = cards[0]?.querySelector("img");
    expect(img?.getAttribute("src")).toBe("https://cdn.example.com/lamp.png");
    expect(img?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(img?.getAttribute("alt")).toBe("");
    expect(cards[0]?.querySelector(".p")?.textContent).toBe("120 ر.س");
    const link = cards[0]?.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://shop.example.com/p/lamp");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link?.textContent).toBe("عرض التفاصيل");
    expect(link?.getAttribute("aria-label")).toBe("عرض التفاصيل: مصباح مكتب");
    // No image or link that is not https.
    expect(cards[1]?.querySelector("img")).toBeNull();
    expect(cards[1]?.querySelector("a")).toBeNull();
    cards[0]?.querySelector("button")?.click();
    expect(onPick).toHaveBeenCalledWith("مصباح مكتب");
  });

  it("empties and hides the box without choices", () => {
    const box = document.createElement("div");
    fillChoices(document, box, choicesOf(CARDS), () => undefined, LABELS);
    fillChoices(document, box, null, () => undefined, LABELS);
    expect(box.hidden).toBe(true);
    expect(box.childElementCount).toBe(0);
  });
});
