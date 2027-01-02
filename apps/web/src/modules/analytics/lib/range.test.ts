import { describe, expect, it } from "vitest";

import { parseTeamRange, presetOf, presetRange, todayIn } from "./range";

const TODAY = "2026-12-31";
const none = { from: null, to: null };

describe("team performance range", () => {
  it("counts days in the workspace's zone, not the server's", () => {
    const late = new Date("2026-12-30T22:30:00.000Z");
    expect(todayIn("Asia/Riyadh", late)).toBe("2026-12-31");
    expect(todayIn("UTC", late)).toBe("2026-12-30");
  });

  it("shows the last 30 days when the address names none", () => {
    expect(parseTeamRange(none, TODAY)).toEqual({
      from: "2026-12-02",
      to: TODAY,
    });
  });

  it("fills in the missing end as the API does", () => {
    expect(parseTeamRange({ from: "2026-12-20", to: null }, TODAY)).toEqual({
      from: "2026-12-20",
      to: TODAY,
    });
    expect(parseTeamRange({ from: null, to: "2026-06-30" }, TODAY)).toEqual({
      from: "2026-06-01",
      to: "2026-06-30",
    });
  });

  it.each([
    ["not a day", { from: "soon", to: "2026-12-31" }],
    ["a day that does not exist", { from: "2026-02-31", to: "2026-03-02" }],
    ["reversed", { from: "2026-12-31", to: "2026-12-01" }],
    ["longer than a year", { from: "2025-12-01", to: "2026-12-31" }],
  ])("refuses %s", (_, asked) => {
    expect(parseTeamRange(asked, TODAY)).toBeNull();
  });

  it("knows which choice a range is", () => {
    expect(presetRange(7, TODAY)).toEqual({ from: "2026-12-25", to: TODAY });
    expect(presetOf(presetRange(90, TODAY), TODAY)).toBe(90);
    expect(presetOf({ from: "2026-12-01", to: TODAY }, TODAY)).toBeUndefined();
  });
});
