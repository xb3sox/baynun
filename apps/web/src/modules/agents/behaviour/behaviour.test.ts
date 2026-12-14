import { describe, expect, it, vi } from "vitest";

import {
  buildBusinessHoursPatch,
  buildPromptVariablesPatch,
  buildStarterPromptsPatch,
  DEFAULT_WORK_WEEK,
  missingPromptVariables,
  promptVariablesIn,
  toBusinessHoursDraft,
  toVariableRows,
  weekdayName,
} from "./behaviour";

import type { AppRouter } from "@workspace/api";

// The real typed client (the app's one checks env on import) over the stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});

describe("starter prompts", () => {
  it("trims, drops empty rows and duplicates, and reports no change", () => {
    expect(
      buildStarterPromptsPatch(["Prices?"], ["  Prices? ", "", "Prices?"]),
    ).toEqual({ ok: true, patch: null });
    expect(
      buildStarterPromptsPatch([], [" Hours? ", "Where are you?"]),
    ).toEqual({ ok: true, patch: ["Hours?", "Where are you?"] });
  });

  it("can clear every prompt", () => {
    expect(buildStarterPromptsPatch(["Prices?"], [" "])).toEqual({
      ok: true,
      patch: [],
    });
  });

  it("refuses more than six or a prompt over 160 characters", () => {
    const seven = ["a", "b", "c", "d", "e", "f", "g"];
    expect(buildStarterPromptsPatch([], seven)).toEqual({
      ok: false,
      error: "tooMany",
    });
    expect(buildStarterPromptsPatch([], ["x".repeat(161)])).toEqual({
      ok: false,
      error: "tooLong",
    });
  });
});

describe("business hours", () => {
  it("starts off with a Sunday to Thursday week in the fallback zone", () => {
    expect(toBusinessHoursDraft(null, "Asia/Riyadh")).toEqual({
      enabled: false,
      timezone: "Asia/Riyadh",
      schedule: DEFAULT_WORK_WEEK,
      offlineReply: "",
    });
    expect(DEFAULT_WORK_WEEK.map((slot) => slot.dayOfWeek)).toEqual([
      0, 1, 2, 3, 4,
    ]);
  });

  it("keeps the saved zone, hours and offline reply", () => {
    expect(
      toBusinessHoursDraft(
        {
          enabled: true,
          timezone: "Asia/Dubai",
          schedule: [{ dayOfWeek: 5, startTime: "16:00", endTime: "22:00" }],
          outOfHoursMessage: "We are closed",
        },
        "Asia/Riyadh",
      ),
    ).toEqual({
      enabled: true,
      timezone: "Asia/Dubai",
      schedule: [{ dayOfWeek: 5, startTime: "16:00", endTime: "22:00" }],
      offlineReply: "We are closed",
    });
  });

  it("sends nothing when unchanged, and the whole setting when changed", () => {
    const saved = toBusinessHoursDraft(null, "Asia/Riyadh");
    expect(buildBusinessHoursPatch(saved, saved)).toEqual({
      ok: true,
      patch: null,
    });
    const result = buildBusinessHoursPatch(saved, {
      ...saved,
      enabled: true,
      offlineReply: "  نحن خارج أوقات العمل  ",
      schedule: [
        { dayOfWeek: 1, startTime: "16:00", endTime: "22:00" },
        { dayOfWeek: 1, startTime: "09:00", endTime: "12:00" },
      ],
    });
    expect(result).toEqual({
      ok: true,
      patch: {
        enabled: true,
        timezone: "Asia/Riyadh",
        // Sorted by day, then opening time.
        schedule: [
          { dayOfWeek: 1, startTime: "09:00", endTime: "12:00" },
          { dayOfWeek: 1, startTime: "16:00", endTime: "22:00" },
        ],
        outOfHoursMessage: "نحن خارج أوقات العمل",
      },
    });
  });

  it("omits an empty offline reply so the default is used", () => {
    const saved = toBusinessHoursDraft(
      {
        enabled: true,
        timezone: "UTC",
        schedule: [{ dayOfWeek: 0, startTime: "09:00", endTime: "17:00" }],
        outOfHoursMessage: "Closed",
      },
      "Asia/Riyadh",
    );
    expect(
      buildBusinessHoursPatch(saved, { ...saved, offlineReply: " " }),
    ).toEqual({
      ok: true,
      patch: {
        enabled: true,
        timezone: "UTC",
        schedule: [{ dayOfWeek: 0, startTime: "09:00", endTime: "17:00" }],
      },
    });
  });

  it("flags hours that close before they open", () => {
    const saved = toBusinessHoursDraft(null, "UTC");
    expect(
      buildBusinessHoursPatch(saved, {
        ...saved,
        enabled: true,
        schedule: [
          { dayOfWeek: 0, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 1, startTime: "18:00", endTime: "09:00" },
          { dayOfWeek: 2, startTime: "", endTime: "17:00" },
        ],
      }),
    ).toEqual({ ok: false, error: "range", invalidSlots: [1, 2] });
  });

  it("refuses an enabled schedule with no open hours", () => {
    const saved = toBusinessHoursDraft(null, "UTC");
    expect(
      buildBusinessHoursPatch(saved, { ...saved, enabled: true, schedule: [] }),
    ).toEqual({ ok: false, error: "noHours", invalidSlots: [] });
  });

  it("names week days in the page language, Sunday first", () => {
    expect(weekdayName(0, "en")).toBe("Sunday");
    expect(weekdayName(6, "en")).toBe("Saturday");
    expect(weekdayName(5, "ar")).toBe("الجمعة");
  });
});

describe("prompt variables", () => {
  it("turns the saved record into editable rows", () => {
    expect(toVariableRows({ city: "Riyadh" })).toEqual([
      { key: "city", value: "Riyadh" },
    ]);
    expect(toVariableRows(null)).toEqual([]);
  });

  it("trims, skips blank rows and reports no change", () => {
    expect(
      buildPromptVariablesPatch({ city: "Riyadh" }, [
        { key: " city ", value: " Riyadh " },
        { key: "", value: "" },
      ]),
    ).toEqual({ ok: true, patch: null });
    expect(
      buildPromptVariablesPatch({ city: "Riyadh" }, [
        { key: "hours", value: "9 to 5" },
      ]),
    ).toEqual({ ok: true, patch: { hours: "9 to 5" } });
    expect(buildPromptVariablesPatch({ city: "Riyadh" }, [])).toEqual({
      ok: true,
      patch: {},
    });
  });

  it("flags bad names, the built-in name, duplicates and empty values", () => {
    expect(
      buildPromptVariablesPatch(null, [
        { key: "2fast", value: "x" },
        { key: "company_name", value: "Acme" },
        { key: "city", value: "Riyadh" },
        { key: "city", value: "Jeddah" },
        { key: "phone", value: "  " },
      ]),
    ).toEqual({
      ok: false,
      rowErrors: [
        "keyInvalid",
        "keyReserved",
        null,
        "keyDuplicate",
        "valueMissing",
      ],
    });
  });

  it("lists the variables the instructions use, and those without a value", () => {
    const prompt = "Serve {company_name} in {city}. Open {hours}. {city}";
    expect(promptVariablesIn(prompt)).toEqual([
      "company_name",
      "city",
      "hours",
    ]);
    expect(
      missingPromptVariables(prompt, [
        { key: "city", value: "Riyadh" },
        { key: "hours", value: " " },
      ]),
    ).toEqual(["hours"]);
  });
});
