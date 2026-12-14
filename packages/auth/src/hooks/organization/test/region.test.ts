import { APIError } from "better-auth/api";
import { describe, expect, it, vi } from "vitest";

import { assertRegionNotChanged, assertSignupRegion } from "../region";

describe("assertSignupRegion (#659)", () => {
  it("allows no region (the ksa default) and ksa", () => {
    expect(() => assertSignupRegion({})).not.toThrow();
    expect(() => assertSignupRegion({ region: "ksa" })).not.toThrow();
  });

  it("rejects unknown, null and unconfigured regions", () => {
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

describe("assertSignupRegion with a database but no storage (#659)", () => {
  it("rejects the region until storage is configured too", async () => {
    vi.resetModules();
    vi.doMock("@workspace/db/region", () => ({
      getDatabaseUrl: () => "postgresql://eu.example/wasil",
    }));
    const { assertSignupRegion: assertWithEuDatabase } =
      await import("../region");
    expect(() => assertWithEuDatabase({ region: "eu" })).toThrow(
      /not available/,
    );
    vi.doUnmock("@workspace/db/region");
  });
});
