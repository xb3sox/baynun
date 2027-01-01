import { describe, expect, it } from "vitest";

import {
  DEFAULT_OUT_OF_HOURS_MESSAGE,
  evaluateBusinessHours,
} from "./business-hours";

import type { AgentBusinessHours } from "@workspace/db/schema";

/**
 * Business-hours window math, ported from the legacy app
 * (`tests/unit/business-hours.test.ts`, issue #78) onto the current
 * `evaluateBusinessHours` contract: `dayOfWeek` 0 = Sunday .. 6 = Saturday,
 * open bound inclusive, close bound exclusive, fixed instants (never
 * `Date.now()`). Asia/Riyadh is UTC+3 with no DST, so the instants are
 * stable; the New York case crosses a real offset (EDT -4).
 *
 * Not ported: the legacy zod schema/JSON parse cases (the API validates with
 * its own schema) and overnight windows (close < open), which the agents API
 * rejects, so they are not part of this contract.
 */

const RIYADH = "Asia/Riyadh";

type Slot = AgentBusinessHours["schedule"][number];

const hours = (
  schedule: Slot[],
  opts: { enabled?: boolean; timezone?: string } = {},
): AgentBusinessHours => ({
  enabled: opts.enabled ?? true,
  timezone: opts.timezone ?? RIYADH,
  schedule,
});

const slot = (dayOfWeek: number, startTime: string, endTime: string): Slot => ({
  dayOfWeek,
  startTime,
  endTime,
});

const isOpen = (config: AgentBusinessHours, now: Date) =>
  evaluateBusinessHours(config, now).isOpen;

// Fixed instants (UTC) -> Asia/Riyadh local:
//  2025-01-15T10:00:00Z = Wed 13:00   2025-01-15T06:00:00Z = Wed 09:00
//  2025-01-15T14:00:00Z = Wed 17:00   2025-01-18T21:30:00Z = Sun 00:30
//  2025-06-15T22:30:00Z = Mon 01:30 (New York: Sun 18:30)
const WED_13 = new Date("2025-01-15T10:00:00Z");
const WED_09 = new Date("2025-01-15T06:00:00Z");
const WED_17 = new Date("2025-01-15T14:00:00Z");
const SUN_0030 = new Date("2025-01-18T21:30:00Z");
const JUN_NY_SUN = new Date("2025-06-15T22:30:00Z");

describe("evaluateBusinessHours: window math (Asia/Riyadh)", () => {
  it("a missing or disabled config is always open", () => {
    expect(isOpen(hours([], { enabled: false }), WED_13)).toBe(true);
    expect(evaluateBusinessHours(null, WED_13)).toEqual({ isOpen: true });
    expect(evaluateBusinessHours(undefined, WED_13)).toEqual({ isOpen: true });
  });

  it("an enabled schedule with no windows is always closed, with a message", () => {
    const result = evaluateBusinessHours(hours([]), WED_13);
    expect(result.isOpen).toBe(false);
    expect(result.outOfHoursMessage).toBeTruthy();
  });

  it("uses the configured out-of-hours message when set", () => {
    const config = { ...hours([]), outOfHoursMessage: "  نغلق الآن  " };
    expect(evaluateBusinessHours(config, WED_13)).toEqual({
      isOpen: false,
      outOfHoursMessage: "نغلق الآن",
    });
  });

  it("matches inside a plain window and misses outside it", () => {
    expect(isOpen(hours([slot(3, "09:00", "17:00")]), WED_13)).toBe(true);
    expect(isOpen(hours([slot(3, "14:00", "18:00")]), WED_13)).toBe(false);
    // Same clock time on another weekday is not covered: days matter.
    expect(isOpen(hours([slot(3, "00:00", "01:00")]), SUN_0030)).toBe(false);
  });

  it("open bound is inclusive, close bound is exclusive", () => {
    const config = hours([slot(3, "09:00", "17:00")]);
    expect(isOpen(config, WED_09)).toBe(true);
    expect(isOpen(config, WED_17)).toBe(false);
  });

  it("supports multiple windows per day", () => {
    const config = hours([
      slot(3, "09:00", "12:00"),
      slot(3, "16:00", "20:00"),
    ]);
    expect(isOpen(config, new Date("2025-01-15T07:00:00Z"))).toBe(true); // 10:00
    expect(isOpen(config, WED_13)).toBe(false); // 13:00, lunch gap
    expect(isOpen(config, WED_17)).toBe(true); // 17:00, evening window
    expect(isOpen(config, new Date("2025-01-15T18:00:00Z"))).toBe(false); // 21:00
  });

  it("a zero-length window (start === end) never matches", () => {
    expect(isOpen(hours([slot(3, "09:00", "09:00")]), WED_09)).toBe(false);
  });

  it("a window may end at 24:00 (end of day)", () => {
    // 2025-01-15T20:30:00Z = Wed 23:30 in Riyadh.
    const late = new Date("2025-01-15T20:30:00Z");
    expect(isOpen(hours([slot(3, "20:00", "24:00")]), late)).toBe(true);
  });

  it("skips windows with unparseable bounds instead of throwing", () => {
    expect(isOpen(hours([slot(3, "09:00", "not-a-time")]), WED_13)).toBe(false);
    expect(isOpen(hours([slot(3, "9:00", "17:00")]), WED_13)).toBe(false);
  });
});

describe("evaluateBusinessHours: timezone edges", () => {
  it("a Sunday window covers the instant in New York but not in Riyadh", () => {
    const schedule = [slot(0, "18:00", "19:00")];
    const ny = hours(schedule, { timezone: "America/New_York" });
    expect(isOpen(ny, JUN_NY_SUN)).toBe(true);
    expect(isOpen(hours(schedule), JUN_NY_SUN)).toBe(false);
  });

  it("a Monday window covers the Riyadh reading of the same instant", () => {
    const schedule = [slot(1, "01:00", "02:00")];
    const ny = hours(schedule, { timezone: "America/New_York" });
    expect(isOpen(hours(schedule), JUN_NY_SUN)).toBe(true);
    expect(isOpen(ny, JUN_NY_SUN)).toBe(false);
  });

  it("midnight reads as 00:xx, never 24:xx", () => {
    // 2025-01-14T21:00:00Z = Wednesday 00:00 in Riyadh.
    const midnight = new Date("2025-01-14T21:00:00Z");
    expect(isOpen(hours([slot(3, "00:00", "00:30")]), midnight)).toBe(true);
  });

  it("an unknown timezone degrades to UTC instead of throwing", () => {
    // JUN_NY_SUN is Sunday 22:30 UTC.
    const bogus = hours([slot(0, "22:00", "23:00")], {
      timezone: "Bogus/Zone",
    });
    expect(isOpen(bogus, JUN_NY_SUN)).toBe(true);
  });

  it("every-day coverage is timezone-independent", () => {
    const everyDay = [0, 1, 2, 3, 4, 5, 6].map((d) =>
      slot(d, "00:00", "24:00"),
    );
    expect(isOpen(hours(everyDay), JUN_NY_SUN)).toBe(true);
    expect(
      isOpen(hours(everyDay, { timezone: "America/New_York" }), JUN_NY_SUN),
    ).toBe(true);
  });
});

const reply = (config: AgentBusinessHours, language?: "ar" | "en") =>
  evaluateBusinessHours(config, new Date("2025-01-15T10:00:00Z"), language)
    .outOfHoursMessage;

describe("evaluateBusinessHours: the reply out of hours", () => {
  const closed = hours([]);

  it("is Arabic for an Arabic agent", () => {
    expect(reply(closed, "ar")).toBe(
      "نحن خارج أوقات العمل الآن. اترك بيانات التواصل وسنرد عليك قريبًا.",
    );
  });

  it("stays English for an English agent, or when no language is set", () => {
    expect(reply(closed, "en")).toBe(DEFAULT_OUT_OF_HOURS_MESSAGE);
    expect(reply(closed)).toBe(DEFAULT_OUT_OF_HOURS_MESSAGE);
  });

  it("never replaces the reply the team wrote", () => {
    const own = { ...closed, outOfHoursMessage: " Back at nine. " };
    expect(reply(own, "ar")).toBe("Back at nine.");
  });
});
