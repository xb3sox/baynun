import { describe, expect, it } from "vitest";

import { formatSlot } from "./slot";

// 23:30 in Riyadh, and still the 31st in UTC.
const NOW = Date.parse("2026-12-31T20:30:00Z");
const slot = (time: string, locale = "en", zone = "Asia/Riyadh") =>
  // Intl puts a narrow space before AM and PM.
  formatSlot(time, locale, zone, NOW).replace(/\s/g, " ");

describe("formatSlot", () => {
  it("names the day next to now, and dates the others", () => {
    expect(slot("2026-12-31T06:00:00Z")).toBe("Today, 9:00 AM");
    expect(slot("2027-01-01T13:30:00Z")).toBe("Tomorrow, 4:30 PM");
    expect(slot("2026-12-30T13:30:00Z")).toBe("Yesterday, 4:30 PM");
    expect(slot("2027-01-02T13:30:00Z")).toBe("Sat, Jan 2, 4:30 PM");
  });

  it("counts days in the appointment's own zone", () => {
    // One instant: already the next day in Riyadh, the same day in London.
    const time = "2026-12-31T21:30:00Z";
    expect(slot(time)).toBe("Tomorrow, 12:30 AM");
    expect(slot(time, "en", "Europe/London")).toBe("Today, 9:30 PM");
  });

  it("speaks Arabic, with digits everyone here reads", () => {
    expect(slot("2027-01-01T13:30:00Z", "ar")).toBe("غدًا، 4:30 م");
    expect(slot("2026-12-31T06:00:00Z", "ar")).toBe("اليوم، 9:00 ص");
  });
});
