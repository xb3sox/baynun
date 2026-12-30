import { describe, expect, it } from "vitest";

import {
  dateTileParts,
  dayRangeToIso,
  formatDateTime,
  formatDay,
  formatPhone,
  fromZonedInputValue,
  joinInputValue,
  splitInputValue,
  timeZoneLabel,
  toZonedInputValue,
} from "./format";

describe("dateTileParts (#289 appointment rows)", () => {
  it("splits the slot into day, month and time in the slot's zone", () => {
    // 23:30 UTC on 3 Dec is already 4 Dec in Riyadh.
    const parts = dateTileParts("2026-12-03T23:30:00Z", "en", "Asia/Riyadh");
    expect(parts.day).toBe("4");
    expect(parts.month).toBe("Dec");
    expect(parts.weekday).toBe("Fri");
    expect(parts.time).toBe("2:30 AM");
  });

  it("uses Arabic names for the ar locale", () => {
    const parts = dateTileParts("2026-12-03T13:30:00Z", "ar", "Asia/Riyadh");
    expect(parts.month).toMatch(/[؀-ۿ]/);
    expect(parts.time).toMatch(/[؀-ۿ]/);
  });
});

describe("formatDateTime", () => {
  it("formats in the requested zone and locale", () => {
    const out = formatDateTime("2026-12-03T13:30:00Z", "en", "Asia/Riyadh");
    expect(out).toContain("4:30");
    expect(out).toContain("PM");
  });

  it("ignores an unknown time zone instead of throwing", () => {
    expect(() =>
      formatDateTime("2026-12-03T13:30:00Z", "en", "Mars/Base"),
    ).not.toThrow();
  });

  it("uses Arabic month names for the ar locale", () => {
    expect(formatDateTime("2026-12-03T13:30:00Z", "ar", "Asia/Riyadh")).toMatch(
      /[؀-ۿ]/,
    );
  });
});

describe("timeZoneLabel", () => {
  it("shows the city and the zone's name, not the raw id", () => {
    const label = timeZoneLabel("Asia/Riyadh", "en");
    expect(label).toMatch(/^Riyadh \(.+\)$/);
    expect(label).not.toContain("Asia/");
  });

  it("names the city in Arabic for the ar locale", () => {
    const label = timeZoneLabel("Asia/Riyadh", "ar");
    expect(label.startsWith("الرياض (")).toBe(true);
    expect(label).not.toContain("Asia/");
  });

  it("falls back to the id's city, spaced and isolated in Arabic", () => {
    expect(timeZoneLabel("America/Port_of_Spain", "en")).toMatch(
      /^Port of Spain \(/,
    );
    expect(timeZoneLabel("America/Port_of_Spain", "ar")).toContain(
      "\u2068Port of Spain\u2069",
    );
  });

  it("falls back to the id for an unknown zone", () => {
    expect(timeZoneLabel("Mars/Base", "en")).toBe("Mars/Base");
  });
});

describe("zoned datetime-local values", () => {
  it("round-trips an instant through the zone", () => {
    const iso = "2026-12-03T13:30:00.000Z";
    const input = toZonedInputValue(iso, "Asia/Riyadh");
    expect(input).toBe("2026-12-03T16:30");
    expect(fromZonedInputValue(input, "Asia/Riyadh")).toBe(iso);
  });

  it("reads wall-clock time in zones with DST", () => {
    // New York is UTC-5 in winter and UTC-4 in summer.
    expect(fromZonedInputValue("2026-01-15T09:00", "America/New_York")).toBe(
      "2026-01-15T14:00:00.000Z",
    );
    expect(fromZonedInputValue("2026-07-15T09:00", "America/New_York")).toBe(
      "2026-07-15T13:00:00.000Z",
    );
  });

  it("rejects a wall time that the clocks skip and takes the first of a repeated one", () => {
    // New York, 2026-03-08: 02:00 jumps to 03:00. 2026-11-01: 02:00 goes back to 01:00.
    expect(
      fromZonedInputValue("2026-03-08T02:30", "America/New_York"),
    ).toBeNull();
    expect(fromZonedInputValue("2026-03-08T03:30", "America/New_York")).toBe(
      "2026-03-08T07:30:00.000Z",
    );
    expect(fromZonedInputValue("2026-11-01T01:30", "America/New_York")).toBe(
      "2026-11-01T05:30:00.000Z",
    );
  });

  it("returns null for empty or invalid input", () => {
    expect(fromZonedInputValue("", "Asia/Riyadh")).toBeNull();
    expect(fromZonedInputValue("2026-12-03", "Asia/Riyadh")).toBeNull();
    expect(fromZonedInputValue("2026-12-03T16:30", "Mars/Base")).toBeNull();
  });
});

describe("dayRangeToIso", () => {
  it("makes the end day exclusive so a single day is covered", () => {
    const range = dayRangeToIso("2026-12-03", "2026-12-03");
    expect(range.from).toBeDefined();
    expect(range.to).toBeDefined();
    expect(
      new Date(range.to!).getTime() - new Date(range.from!).getTime(),
    ).toBe(24 * 60 * 60 * 1000);
  });

  it("leaves unset ends out", () => {
    expect(dayRangeToIso("", "")).toEqual({});
    expect(Object.keys(dayRangeToIso("2026-12-03", ""))).toEqual(["from"]);
  });
});

describe("splitInputValue / joinInputValue", () => {
  it("splits a wall time into the date and time pickers' values", () => {
    expect(splitInputValue("2026-12-03T16:30")).toEqual({
      date: "2026-12-03",
      time: "16:30",
    });
    expect(splitInputValue("")).toEqual({ date: "", time: "" });
  });

  it("joins them back, empty until both are picked", () => {
    expect(joinInputValue("2026-12-03", "16:30")).toBe("2026-12-03T16:30");
    expect(joinInputValue("2026-12-03", "")).toBe("");
    expect(joinInputValue("", "16:30")).toBe("");
  });
});

describe("formatPhone", () => {
  it.each([
    ["+966500000014", "+966 50 000 0014"],
    ["+971501234567", "+971 50 123 4567"],
    ["+97141234567", "+971 4 123 4567"],
    ["+96550001234", "+965 5000 1234"],
    ["+201012345678", "+20 10 1234 5678"],
    ["+962790123456", "+962 7 9012 3456"],
  ])("groups %s", (stored, shown) => {
    expect(formatPhone(stored)).toBe(shown);
  });

  // A copy row shows keys and addresses through this too.
  it.each([
    "0559876543",
    "+9665",
    "+4915112345678",
    "+966 50 000 0014",
    "",
    "966500000014",
    "bk_live_+966500000014",
    "sara+966500000014@example.com",
    "https://example.com/+966500000014",
  ])("leaves %s as it is", (phone) => {
    expect(formatPhone(phone)).toBe(phone);
  });
});

describe("formatDay", () => {
  const now = new Date("2026-12-30T09:00:00Z");

  it("leaves out this year and shows any other", () => {
    expect(formatDay("2026-03-05T09:00:00Z", "en", now)).toBe("Mar 5");
    expect(formatDay("2025-03-05T09:00:00Z", "en", now)).toBe("Mar 5, 2025");
  });

  it("keeps Latin digits in Arabic", () => {
    expect(formatDay("2026-12-30T09:00:00Z", "ar", now)).toBe("30 ديسمبر");
  });
});
