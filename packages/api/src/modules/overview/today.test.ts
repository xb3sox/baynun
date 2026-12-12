import { describe, expect, it } from "vitest";

import { appointmentsToday } from "./service";

const row = (id: string, startsAt: string, timezone = "Asia/Riyadh") => ({
  id,
  startsAt: new Date(startsAt),
  timezone,
  workspaceTimeZone: null,
});

describe("Home's today's appointments (issue #291)", () => {
  // 22:30Z on 14 June is 01:30 on 15 June in Riyadh (UTC+3).
  const now = new Date("2030-06-14T22:30:00.000Z");

  it("bounds today by the appointment's zone, not by UTC", () => {
    const today = appointmentsToday(
      [
        // 01:00 Riyadh on the 15th: still the 14th in UTC.
        row("early", "2030-06-14T22:00:00.000Z"),
        // 13:00 Riyadh on the 15th: the next UTC day.
        row("afternoon", "2030-06-15T10:00:00.000Z"),
        // 23:00 Riyadh on the 14th: same UTC day as now, but yesterday.
        row("yesterday", "2030-06-14T20:00:00.000Z"),
        // 00:30 Riyadh on the 16th: tomorrow.
        row("tomorrow", "2030-06-15T21:30:00.000Z"),
      ],
      now,
    );
    expect(today.count).toBe(2);
    expect(today.items.map((item) => item.id)).toEqual(["early", "afternoon"]);
    expect(today.items[0]).not.toHaveProperty("workspaceTimeZone");
  });

  it("falls back to the workspace zone, then the default, for a bad zone", () => {
    const today = appointmentsToday(
      [
        {
          ...row("utc-workspace", "2030-06-14T23:00:00.000Z", "Not/AZone"),
          workspaceTimeZone: "UTC",
        },
        row("default", "2030-06-14T22:00:00.000Z", "Not/AZone"),
      ],
      now,
    );
    // In UTC it is still the 14th: 23:00Z is today there.
    expect(today.items.map((item) => [item.id, item.timezone])).toEqual([
      ["utc-workspace", "UTC"],
      ["default", "Asia/Riyadh"],
    ]);
  });

  it("caps the list at five but counts them all", () => {
    const rows = Array.from({ length: 7 }, (_, i) =>
      row(`a${i}`, `2030-06-15T0${i + 1}:00:00.000Z`),
    );
    const today = appointmentsToday(rows, now);
    expect(today.count).toBe(7);
    expect(today.items).toHaveLength(5);
  });
});
