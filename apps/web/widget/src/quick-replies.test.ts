import { describe, expect, it } from "vitest";

import { currentQuickReplies, quickRepliesOf } from "./quick-replies";

describe("widget quick replies (issue #494)", () => {
  it("keeps well-formed buttons only", () => {
    expect(
      quickRepliesOf([
        { id: "a", label: " Yes " },
        { id: "b", label: "" },
        { id: 3, label: "No" },
        null,
      ]),
    ).toEqual([{ id: "a", label: "Yes" }]);
    expect(quickRepliesOf(undefined)).toEqual([]);
  });

  it("shows the last AI reply's buttons, nothing after the visitor answers", () => {
    const buttons = [{ id: "a", label: "Yes" }];
    expect(
      currentQuickReplies([{ role: "user" }, { role: "assistant", buttons }]),
    ).toEqual(buttons);
    expect(
      currentQuickReplies([{ role: "assistant", buttons }, { role: "user" }]),
    ).toEqual([]);
    expect(currentQuickReplies([{ role: "human", buttons }])).toEqual([]);
  });
});
