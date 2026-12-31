import { describe, expect, it } from "vitest";

import { appointmentTime, monthName, weekStart } from "./period";

describe("periods as a person reads them", () => {
  it.each([
    ["2026-W50", "7 December 2026", "7 ديسمبر 2026"],
    // The first and the last week may start or end in another year.
    ["2026-W01", "29 December 2025", "29 ديسمبر 2025"],
    ["2026-W53", "28 December 2026", "28 ديسمبر 2026"],
    ["2027-W01", "4 January 2027", "4 يناير 2027"],
  ])("%s starts on %s", (week, en, ar) => {
    expect(weekStart(week, "en")).toBe(en);
    expect(weekStart(week, "ar")).toBe(ar);
  });

  it("names a month", () => {
    expect(monthName("2026-12", "en")).toBe("December 2026");
    expect(monthName("2026-12", "ar")).toBe("ديسمبر 2026");
  });

  it.each([
    [
      "Asia/Riyadh",
      "2030-01-03T10:30:00.000Z",
      { day: "Thursday, 3 January 2030", hour: "1:30 pm", zone: "Riyadh time" },
      { day: "الخميس، 3 يناير 2030", hour: "1:30 م" },
    ],
    // Already the next day by the clock of the place.
    [
      "Asia/Dubai",
      "2030-01-03T20:30:00.000Z",
      { day: "Friday, 4 January 2030", hour: "12:30 am", zone: "Dubai time" },
      { day: "الجمعة، 4 يناير 2030", hour: "12:30 ص" },
    ],
  ])("says when an appointment is in %s", (zone, at, en, ar) => {
    expect(appointmentTime(at, zone, "en")).toEqual(en);
    expect(appointmentTime(at, zone, "ar")).toMatchObject(ar);
    // The name itself comes with the runtime, and may change with it.
    expect(appointmentTime(at, zone, "ar")?.zone).toMatch(/^[\p{L} ]+$/u);
  });

  // The sign in these ids is the reverse of the offset: Etc/GMT-3 is GMT+3.
  it.each([
    ["Etc/GMT-3", "1:30 pm", /^GMT\+0?3/],
    ["etc/gmt-3", "1:30 pm", /^GMT\+0?3/],
    ["Etc/GMT+5", "5:30 am", /^GMT-0?5/],
  ])("names the real offset of %s", (zone, hour, name) => {
    const time = appointmentTime("2030-01-03T10:30:00.000Z", zone, "en");
    expect(time?.hour).toBe(hour);
    expect(time?.zone).toMatch(name);
  });

  it.each([
    ["2030-01-03T10:30:00.000Z", "Mars/Base"],
    ["soon", "Asia/Riyadh"],
  ])("does not guess at %s in %s", (at, zone) => {
    expect(appointmentTime(at, zone, "en")).toBeNull();
  });

  it("leaves any other text as it is", () => {
    expect(weekStart("this week", "en")).toBe("this week");
    expect(monthName("this month", "ar")).toBe("this month");
  });
});
