import { describe, expect, it } from "vitest";

import {
  filterText,
  fromIsoDay,
  toDayRange,
  toNumberRange,
  toText,
} from "./data-table-filters";

describe("date filters", () => {
  it("come back as the same days, also from the address bar", () => {
    const stored = [fromIsoDay("2026-03-01"), fromIsoDay("2026-03-09")];
    const days = { from: "2026-03-01", to: "2026-03-09" };
    expect(toDayRange(stored)).toEqual(days);
    expect(toDayRange(stored.map(String))).toEqual(days);
  });

  it("allow one end, or none", () => {
    expect(toDayRange([fromIsoDay("2026-03-01"), undefined])).toEqual({
      from: "2026-03-01",
      to: "",
    });
    expect(toDayRange(undefined)).toEqual({ from: "", to: "" });
    expect(fromIsoDay("")).toBeUndefined();
  });

  it("read as days with 0-9 digits in both languages", () => {
    const stored = [fromIsoDay("2026-03-01"), fromIsoDay("2026-03-09")];
    expect(filterText(stored, "dateRange", "en")).toMatch(/2026.+–.+2026/);
    expect(filterText(stored, "dateRange", "ar")).toMatch(/2026.+–.+2026/);
  });
});

describe("number filters", () => {
  it("take numbers or their texts, and refuse anything else", () => {
    expect(toNumberRange([1, 5])).toEqual([1, 5]);
    expect(toNumberRange(["1", "5"])).toEqual([1, 5]);
    expect(toNumberRange(["a", "5"])).toBeUndefined();
    expect(toNumberRange([1])).toBeUndefined();
    expect(filterText([1, 5], "range", "en")).toBe("1 – 5");
  });
});

describe("search text", () => {
  it("is a text whatever the address bar gives", () => {
    expect(toText("sara")).toBe("sara");
    expect(toText(["sara"])).toBe("sara");
    expect(toText(undefined)).toBe("");
  });
});
