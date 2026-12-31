import { describe, expect, it } from "vitest";

import {
  countryAccessSettingSchema,
  countryName,
  countryOptions,
  parseCountryCodes,
} from "./country-access";

describe("parseCountryCodes", () => {
  it("upper-cases, de-duplicates and splits on commas or spaces", () => {
    expect(parseCountryCodes(" sa, AE ae\nkw")).toEqual({
      codes: ["SA", "AE", "KW"],
      invalid: [],
    });
  });

  it("accepts the Arabic comma", () => {
    expect(parseCountryCodes("SA، EG").codes).toEqual(["SA", "EG"]);
  });

  it("reports anything that is not two letters", () => {
    expect(parseCountryCodes("SA, Egypt, 1A")).toEqual({
      codes: ["SA"],
      invalid: ["Egypt", "1A"],
    });
  });

  it("an empty field has no codes", () => {
    expect(parseCountryCodes("  , ")).toEqual({ codes: [], invalid: [] });
  });
});

describe("countryAccessSettingSchema", () => {
  it("reads a saved rule", () => {
    expect(
      countryAccessSettingSchema.parse({ mode: "block", countries: ["SA"] }),
    ).toEqual({ mode: "block", countries: ["SA"] });
  });

  it("reads missing or malformed values as unset", () => {
    expect(countryAccessSettingSchema.parse(undefined)).toBeUndefined();
    expect(countryAccessSettingSchema.parse({ mode: "deny" })).toBeNull();
  });
});

describe("countryName", () => {
  it("names the country in the UI language", () => {
    expect(countryName("SA", "en")).toBe("Saudi Arabia");
    expect(countryName("SA", "ar")).toMatch(/[؀-ۿ]/);
  });
});

describe("countryOptions", () => {
  it("lists every country once, the Gulf first and the rest by name", () => {
    const options = countryOptions("en");
    const codes = options.map(({ value }) => value);
    expect(codes).toHaveLength(249);
    expect(new Set(codes).size).toBe(249);
    expect(codes.slice(0, 6)).toEqual(["SA", "AE", "KW", "QA", "BH", "OM"]);
    const names = options.slice(6).map(({ label }) => label);
    expect(names).toEqual(names.toSorted((a, b) => a.localeCompare(b, "en")));
    // Each one has a name, not only its code.
    expect(options.filter(({ label, value }) => label === value)).toEqual([]);
  });
});
