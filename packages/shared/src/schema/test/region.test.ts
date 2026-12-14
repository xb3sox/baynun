import { describe, expect, it } from "vitest";

import { DEFAULT_REGION, REGIONS, regionSchema } from "../region";

describe("regionSchema (#659)", () => {
  it("accepts every supported region", () => {
    expect(REGIONS).toEqual(["ksa", "eu", "us"]);
    for (const region of REGIONS) {
      expect(regionSchema.parse(region)).toBe(region);
    }
  });

  it("defaults to ksa", () => {
    expect(DEFAULT_REGION).toBe("ksa");
  });

  it("rejects unknown or missing regions", () => {
    expect(regionSchema.safeParse("uk").success).toBe(false);
    expect(regionSchema.safeParse("KSA").success).toBe(false);
    expect(regionSchema.safeParse(undefined).success).toBe(false);
  });
});
