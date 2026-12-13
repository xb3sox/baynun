import { describe, expect, it } from "vitest";

import {
  EMPTY_SLA_DRAFT,
  formatSlaDuration,
  parseSlaMinutes,
  slaBadgeStyle,
  slaDraftOf,
  slaPolicyFromDraft,
  toggleIn,
} from "./sla";

const MIN = 60_000;

describe("formatSlaDuration", () => {
  it("shows at most two units, largest first", () => {
    expect(formatSlaDuration(45 * MIN, "en")).toBe("45 min");
    expect(formatSlaDuration(125 * MIN, "en")).toBe("2 hr 5 min");
    expect(formatSlaDuration(120 * MIN, "en")).toBe("2 hr");
    expect(formatSlaDuration((3 * 1440 + 4 * 60 + 59) * MIN, "en")).toBe(
      "3 days 4 hr",
    );
  });

  it("rounds up to the minute and reads overdue time as a length", () => {
    expect(formatSlaDuration(1, "en")).toBe("1 min");
    expect(formatSlaDuration(0, "en")).toBe("1 min");
    expect(formatSlaDuration(-5 * MIN, "en")).toBe("5 min");
  });

  it("formats in the UI language with Latin digits", () => {
    const ar = formatSlaDuration(125 * MIN, "ar");
    expect(ar).not.toMatch(/[A-Za-z]/);
    expect(ar).not.toMatch(/[٠-٩۰-۹]/);
    expect(ar).toMatch(/2.*5/);
  });
});

describe("slaBadgeStyle", () => {
  it("is calm while running, amber at risk, red once late", () => {
    expect(slaBadgeStyle("running")).toBe("outline");
    expect(slaBadgeStyle("at_risk")).toBe("warning");
    expect(slaBadgeStyle("breached")).toBe("destructive");
  });
});

describe("parseSlaMinutes", () => {
  it("reads empty as not tracked and rejects anything but whole minutes", () => {
    expect(parseSlaMinutes("")).toBeNull();
    expect(parseSlaMinutes("  ")).toBeNull();
    expect(parseSlaMinutes("30")).toBe(30);
    expect(parseSlaMinutes("0")).toBeUndefined();
    expect(parseSlaMinutes("1.5")).toBeUndefined();
    expect(parseSlaMinutes("-3")).toBeUndefined();
    expect(parseSlaMinutes(String(30 * 1440 + 1))).toBeUndefined();
  });
});

describe("slaPolicyFromDraft", () => {
  it("needs a name and at least one target", () => {
    expect(slaPolicyFromDraft({ ...EMPTY_SLA_DRAFT, name: " " })).toEqual({
      ok: false,
      error: "name",
    });
    expect(slaPolicyFromDraft({ ...EMPTY_SLA_DRAFT, name: "VIP" })).toEqual({
      ok: false,
      error: "noTarget",
    });
    expect(
      slaPolicyFromDraft({
        ...EMPTY_SLA_DRAFT,
        name: "VIP",
        firstResponse: "abc",
      }),
    ).toEqual({ ok: false, error: "minutes" });
  });

  it("builds the API body and round-trips a stored policy", () => {
    const result = slaPolicyFromDraft({
      ...EMPTY_SLA_DRAFT,
      name: " VIP ",
      firstResponse: "15",
      resolution: "480",
      priorities: ["urgent"],
      channels: ["whatsapp"],
      labelIds: ["l1"],
      position: "2",
    });
    expect(result).toEqual({
      ok: true,
      policy: {
        name: "VIP",
        enabled: true,
        businessHoursOnly: true,
        firstResponseMinutes: 15,
        nextResponseMinutes: null,
        resolutionMinutes: 480,
        priorities: ["urgent"],
        channels: ["whatsapp"],
        labelIds: ["l1"],
        position: 2,
      },
    });
    if (!result.ok) throw new Error("unreachable");
    expect(slaPolicyFromDraft(slaDraftOf(result.policy))).toEqual(result);
  });

  it("drops channels a policy cannot match", () => {
    const draft = slaDraftOf({
      name: "Old",
      enabled: true,
      businessHoursOnly: false,
      firstResponseMinutes: 10,
      nextResponseMinutes: null,
      resolutionMinutes: null,
      priorities: [],
      channels: ["playground", "email"],
      labelIds: [],
      position: 0,
    });
    expect(draft.channels).toEqual(["email"]);
  });
});

describe("toggleIn", () => {
  it("adds a missing value and removes a present one", () => {
    expect(toggleIn(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleIn(["a", "b"], "a")).toEqual(["b"]);
  });
});
