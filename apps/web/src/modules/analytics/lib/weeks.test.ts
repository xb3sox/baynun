import { describe, expect, it } from "vitest";

import { isWeekly, toWeeks } from "./weeks";

const days = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    date: new Date(Date.UTC(2026, 9, 3 + index)).toISOString().slice(0, 10),
    conversations: 1,
    handedOff: index % 2,
  }));

describe("weeks of a long period", () => {
  it("keeps a bar a day up to a month", () => {
    expect(isWeekly(days(30))).toBe(false);
    expect(isWeekly(days(90))).toBe(true);
  });

  it("ends on the last day and loses no conversation", () => {
    const weeks = toWeeks(days(90));
    expect(weeks).toHaveLength(13);
    expect(weeks.map((week) => week.conversations)).toEqual([
      6,
      ...Array.from({ length: 12 }, () => 7),
    ]);
    expect(weeks.reduce((sum, week) => sum + week.handedOff, 0)).toBe(45);
    expect(weeks[0]?.date).toBe("2026-10-03");
    expect(weeks.at(-1)?.date).toBe("2026-12-25");
  });

  it("starts with a whole week when the days divide by seven", () => {
    expect(toWeeks(days(35)).map((week) => week.conversations)).toEqual([
      7, 7, 7, 7, 7,
    ]);
  });
});
