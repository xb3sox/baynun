import { describe, expect, it } from "vitest";

import {
  bulkSummary,
  selectionState,
  shownSelection,
  toggleSelected,
} from "./bulk";

describe("inbox bulk selection (#517)", () => {
  it("checks and unchecks conversations without touching the others", () => {
    const one = toggleSelected(new Set(), "a", true);
    const two = toggleSelected(one, "b", true);
    expect([...two]).toEqual(["a", "b"]);
    expect([...toggleSelected(two, "a", false)]).toEqual(["b"]);
    expect([...one]).toEqual(["a"]);
  });

  it("acts only on selected conversations the list still shows, in its order", () => {
    const selected = new Set(["c", "gone", "a"]);
    expect(shownSelection(["a", "b", "c"], selected)).toEqual(["a", "c"]);
  });

  it("drives the select-all checkbox", () => {
    const rows = ["a", "b"];
    expect(selectionState(rows, new Set())).toBe("none");
    expect(selectionState(rows, new Set(["a", "gone"]))).toBe("some");
    expect(selectionState(rows, new Set(["a", "b"]))).toBe("all");
    expect(selectionState([], new Set(["gone"]))).toBe("none");
  });

  it("counts what a bulk request updated and skipped", () => {
    expect(bulkSummary([{ ok: true }, { ok: false }, { ok: true }])).toEqual({
      done: 2,
      skipped: 1,
    });
  });
});
