import { describe, expect, it } from "vitest";

import { HttpException } from "@workspace/shared/utils";

import { performanceRange, zonedDay, zonedDayStart } from "./performance";

const start = (day: string, zone: string) =>
  zonedDayStart(day, zone).toISOString();

describe("staff performance range (issue #519)", () => {
  it("names the calendar day an instant falls on in a zone", () => {
    const instant = new Date("2030-06-09T21:00:00.000Z");
    expect(zonedDay(instant, "Asia/Riyadh")).toBe("2030-06-10");
    expect(zonedDay(instant, "UTC")).toBe("2030-06-09");
  });

  it("starts a day at the zone's midnight, across daylight saving", () => {
    expect(start("2030-06-10", "Asia/Riyadh")).toBe("2030-06-09T21:00:00.000Z");
    expect(start("2030-06-10", "Asia/Kolkata")).toBe(
      "2030-06-09T18:30:00.000Z",
    );
    expect(start("2030-06-10", "UTC")).toBe("2030-06-10T00:00:00.000Z");
    // New York moves to EDT at 02:00 on 10 March and back on 3 November.
    expect(start("2030-03-10", "America/New_York")).toBe(
      "2030-03-10T05:00:00.000Z",
    );
    expect(start("2030-03-11", "America/New_York")).toBe(
      "2030-03-11T04:00:00.000Z",
    );
    expect(start("2030-11-03", "America/New_York")).toBe(
      "2030-11-03T04:00:00.000Z",
    );
    expect(start("2030-11-04", "America/New_York")).toBe(
      "2030-11-04T05:00:00.000Z",
    );
  });

  it("defaults to the 30 days ending today in the workspace's zone", () => {
    // 22:00 UTC on the 15th is already the 16th in Riyadh.
    const now = new Date("2030-06-15T22:00:00.000Z");
    expect(performanceRange({}, "Asia/Riyadh", now)).toEqual({
      from: "2030-05-18",
      to: "2030-06-16",
      timeZone: "Asia/Riyadh",
      start: new Date("2030-05-17T21:00:00.000Z"),
      end: new Date("2030-06-16T21:00:00.000Z"),
    });
    expect(performanceRange({ to: "2030-01-10" }, "UTC", now)).toMatchObject({
      from: "2029-12-12",
      to: "2030-01-10",
    });
  });

  it("takes one day up to a year, and refuses anything else", () => {
    expect(
      performanceRange({ from: "2030-06-10", to: "2030-06-10" }, "UTC"),
    ).toMatchObject({
      start: new Date("2030-06-10T00:00:00.000Z"),
      end: new Date("2030-06-11T00:00:00.000Z"),
    });
    expect(
      performanceRange({ from: "2029-06-10", to: "2030-06-10" }, "UTC"),
    ).toMatchObject({ from: "2029-06-10" });
    for (const input of [
      { from: "2030-06-11", to: "2030-06-10" },
      { from: "2029-06-09", to: "2030-06-10" },
    ]) {
      expect(() => performanceRange(input, "UTC")).toThrow(HttpException);
    }
  });
});
