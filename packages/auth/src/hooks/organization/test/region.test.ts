import { APIError } from "better-auth/api";
import { describe, expect, it } from "vitest";

import {
  assertRegionNotChanged,
  assertSignupRegion,
  SIGNUP_REGIONS,
} from "../region";

describe("assertSignupRegion (#659)", () => {
  it("allows no region (the ksa default) and ksa", () => {
    expect(() => assertSignupRegion({})).not.toThrow();
    expect(() => assertSignupRegion({ region: "ksa" })).not.toThrow();
  });

  it("rejects unknown, null and not-yet-offered regions", () => {
    for (const region of ["uk", null, "eu", "us"]) {
      expect(() => assertSignupRegion({ region })).toThrow(APIError);
    }
  });
});

describe("assertRegionNotChanged (#659)", () => {
  it("allows updates that leave the region out", () => {
    expect(() => assertRegionNotChanged({ name: "New" })).not.toThrow();
  });

  it("rejects any update that sends a region", () => {
    expect(() => assertRegionNotChanged({ region: "ksa" })).toThrow(APIError);
    expect(() => assertRegionNotChanged({ region: "eu" })).toThrow(APIError);
  });
});

describe("signup regions (#659)", () => {
  it("offers only ksa until tenant operations route by region", () => {
    expect(SIGNUP_REGIONS).toEqual(["ksa"]);
  });
});
