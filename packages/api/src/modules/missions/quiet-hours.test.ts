import { describe, expect, it } from "vitest";

import { isQuietHour, isValidTimeZone, nextSendTime } from "./quiet-hours";

describe("mission quiet hours (issue #533)", () => {
  it("treats equal start and end as no quiet hours", () => {
    expect(isQuietHour(3, 9, 9)).toBe(false);
  });

  it("handles a window inside one day and one across midnight", () => {
    expect(isQuietHour(13, 12, 14)).toBe(true);
    expect(isQuietHour(14, 12, 14)).toBe(false);
    expect(isQuietHour(23, 21, 9)).toBe(true);
    expect(isQuietHour(3, 21, 9)).toBe(true);
    expect(isQuietHour(9, 21, 9)).toBe(false);
    expect(isQuietHour(20, 21, 9)).toBe(false);
  });

  it("keeps a time outside quiet hours as it is", () => {
    // 12:00 in Riyadh (UTC+3).
    const at = new Date("2026-12-10T09:00:00Z");
    expect(
      nextSendTime(at, { start: 21, end: 9, timeZone: "Asia/Riyadh" }),
    ).toEqual(at);
  });

  it("moves a time inside quiet hours to their local end", () => {
    // 23:30 in Riyadh: the next send is 09:00 Riyadh (06:00 UTC) next day.
    const at = new Date("2026-12-10T20:30:00Z");
    expect(
      nextSendTime(at, { start: 21, end: 9, timeZone: "Asia/Riyadh" }),
    ).toEqual(new Date("2026-12-11T06:00:00Z"));
  });

  it("follows half-hour time zones", () => {
    // 22:00 in Kolkata (UTC+5:30) -> 08:00 Kolkata = 02:30 UTC.
    const at = new Date("2026-12-10T16:30:00Z");
    expect(
      nextSendTime(at, { start: 21, end: 8, timeZone: "Asia/Kolkata" }),
    ).toEqual(new Date("2026-12-11T02:30:00Z"));
  });

  it("validates IANA time zones", () => {
    expect(isValidTimeZone("Asia/Riyadh")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
  });
});
