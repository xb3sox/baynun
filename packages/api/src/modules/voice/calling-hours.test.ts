import { describe, expect, it } from "vitest";

import {
  DEFAULT_CALLING_DAYS,
  isWithinCallingWindow,
  nextCallTime,
} from "./calling-hours";

const RIYADH = {
  start: 9,
  end: 21,
  days: DEFAULT_CALLING_DAYS,
  timeZone: "Asia/Riyadh",
};

// Riyadh is UTC+3 all year. 2026-12-13 is a Sunday.
const at = (iso: string) => new Date(iso);

describe("calling hours (issue #530)", () => {
  it("allows a call inside the local hours of an allowed day", () => {
    expect(isWithinCallingWindow(at("2026-12-13T06:00:00Z"), RIYADH)).toBe(
      true,
    ); // Sun 09:00
    expect(isWithinCallingWindow(at("2026-12-13T17:59:00Z"), RIYADH)).toBe(
      true,
    ); // Sun 20:59
  });

  it("refuses before the start, from the end hour, and on Friday", () => {
    expect(isWithinCallingWindow(at("2026-12-13T05:59:00Z"), RIYADH)).toBe(
      false,
    ); // Sun 08:59
    expect(isWithinCallingWindow(at("2026-12-13T18:00:00Z"), RIYADH)).toBe(
      false,
    ); // Sun 21:00
    expect(isWithinCallingWindow(at("2026-12-18T09:00:00Z"), RIYADH)).toBe(
      false,
    ); // Fri 12:00
  });

  it("moves a call to the next allowed local start", () => {
    // Sun 22:30 -> Mon 09:00.
    expect(nextCallTime(at("2026-12-13T19:30:00Z"), RIYADH)).toEqual(
      at("2026-12-14T06:00:00Z"),
    );
    // Thu 21:10 -> Sat 09:00 (Friday is skipped).
    expect(nextCallTime(at("2026-12-17T18:10:00Z"), RIYADH)).toEqual(
      at("2026-12-19T06:00:00Z"),
    );
    // Already inside: unchanged.
    const inside = at("2026-12-13T10:15:00Z");
    expect(nextCallTime(inside, RIYADH)).toEqual(inside);
  });
});
