// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { fillFollowUps, followUpsOf, visibleFollowUps } from "./followups";

/** Issue #101: up to 3 suggested follow-up replies after an AI answer. */

describe("followUpsOf", () => {
  it("keeps up to three non-blank strings from the server", () => {
    expect(followUpsOf(["a", 1, " ", "b", "c", "d"])).toEqual(["a", "b", "c"]);
    expect(followUpsOf(undefined)).toEqual([]);
    expect(followUpsOf("a")).toEqual([]);
  });
});

describe("visibleFollowUps", () => {
  const reply = { role: "assistant", suggestions: ["Fridays?", "Parking?"] };

  it("shows the newest AI answer's suggestions while the AI handles the chat", () => {
    expect(visibleFollowUps(reply, { handling: "ai", busy: false })).toEqual([
      "Fridays?",
      "Parking?",
    ]);
  });

  it("hides them during a turn, after a handoff, or under another message", () => {
    expect(visibleFollowUps(reply, { handling: "ai", busy: true })).toEqual([]);
    expect(
      visibleFollowUps(reply, { handling: "waiting", busy: false }),
    ).toEqual([]);
    expect(
      visibleFollowUps(
        { role: "user", suggestions: ["x"] },
        { handling: "ai", busy: false },
      ),
    ).toEqual([]);
    expect(
      visibleFollowUps(
        { role: "human", suggestions: ["x"] },
        { handling: "ai", busy: false },
      ),
    ).toEqual([]);
    expect(
      visibleFollowUps(undefined, { handling: "ai", busy: false }),
    ).toEqual([]);
  });
});

describe("fillFollowUps", () => {
  it("renders one labelled chip per suggestion and sends the clicked one", () => {
    const box = document.createElement("div");
    const onPick = vi.fn<(text: string) => void>();
    fillFollowUps(document, box, ["كم السعر؟", "Do you deliver?"], onPick);

    const chips = [...box.querySelectorAll("button")];
    expect(box.hidden).toBe(false);
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "كم السعر؟",
      "Do you deliver?",
    ]);
    // Each chip picks its own direction (Arabic in an English page and back).
    expect(chips.every((chip) => chip.dir === "auto")).toBe(true);
    expect(chips.every((chip) => chip.type === "button")).toBe(true);

    chips[0]?.click();
    expect(onPick).toHaveBeenCalledWith("كم السعر؟");
  });

  it("empties and hides the group when there is nothing to show", () => {
    const box = document.createElement("div");
    fillFollowUps(document, box, ["One?"], () => undefined);
    fillFollowUps(document, box, [], () => undefined);
    expect(box.hidden).toBe(true);
    expect(box.children).toHaveLength(0);
  });

  it("renders text, never markup", () => {
    const box = document.createElement("div");
    fillFollowUps(
      document,
      box,
      ["<img src=x onerror=alert(1)>"],
      () => undefined,
    );
    expect(box.querySelector("img")).toBeNull();
    expect(box.textContent).toBe("<img src=x onerror=alert(1)>");
  });
});
