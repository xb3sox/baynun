import { describe, expect, it } from "vitest";

import { firstSearchValue, fromRouteParam, toPathParam } from "./params";

describe("help center route params", () => {
  it("reads an encoded Arabic segment back as text", () => {
    expect(fromRouteParam(encodeURIComponent("الشحن"))).toBe("الشحن");
    expect(fromRouteParam("الشحن")).toBe("الشحن");
    expect(fromRouteParam("%E0%A4%A")).toBe("%E0%A4%A");
  });

  it("encodes a slug as exactly one path segment", () => {
    expect(toPathParam("../../organizations/x")).toBe(
      "..%2F..%2Forganizations%2Fx",
    );
    expect(toPathParam("%2E%2E%2Fsecret")).toBe("..%2Fsecret");
    expect(toPathParam("..")).toBeNull();
    expect(toPathParam("%2e%2E")).toBeNull();
    expect(toPathParam(".")).toBeNull();
    expect(toPathParam("")).toBeNull();
    expect(toPathParam("return-policy")).toBe("return-policy");
    expect(toPathParam(encodeURIComponent("الشحن"))).toBe(
      encodeURIComponent("الشحن"),
    );
  });

  it("takes the first non-empty search value", () => {
    expect(firstSearchValue(["  refund ", "x"])).toBe("refund");
    expect(firstSearchValue("   ")).toBeUndefined();
    expect(firstSearchValue(undefined)).toBeUndefined();
  });
});
