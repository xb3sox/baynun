import { describe, expect, it } from "vitest";

import { cleanCapacity, MAX_CAPACITY, parseCapacity } from "./capacity";

describe("a person's capacity", () => {
  it("reads a whole number in range", () => {
    expect(parseCapacity("0")).toBe(0);
    expect(parseCapacity(" 12 ")).toBe(12);
    expect(parseCapacity(String(MAX_CAPACITY))).toBe(MAX_CAPACITY);
  });

  it("reads blank as no limit", () => {
    expect(parseCapacity("")).toBeNull();
    expect(parseCapacity("  ")).toBeNull();
  });

  it("refuses anything else, so a slip never lifts the limit", () => {
    for (const text of ["-1", "1.5", "1e2", "ten", String(MAX_CAPACITY + 1)]) {
      expect(parseCapacity(text)).toBeUndefined();
    }
  });

  it("keeps the digits of what is typed, Arabic ones too", () => {
    expect(cleanCapacity("١٢")).toBe("12");
    expect(cleanCapacity("1a2-")).toBe("12");
    expect(cleanCapacity("5000")).toBe("500");
    expect(cleanCapacity("abc")).toBe("");
  });
});
