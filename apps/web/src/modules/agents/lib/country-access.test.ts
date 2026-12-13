import { describe, expect, it } from "vitest";

import {
  countryAccessSettingSchema,
  countryName,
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
