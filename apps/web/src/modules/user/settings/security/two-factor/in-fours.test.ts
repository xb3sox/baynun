import { describe, expect, it } from "vitest";

import { inFours } from "./in-fours";

describe("inFours", () => {
  it("splits a key in groups of four, and adds nothing at the end", () => {
    expect(inFours("JBSWY3DPEHPK3PXP")).toBe("JBSW Y3DP EHPK 3PXP");
    expect(inFours("JBSWY3")).toBe("JBSW Y3");
    expect(inFours("")).toBe("");
  });

  it("changes nothing but the spaces", () => {
    const key = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    expect(inFours(key).replaceAll(" ", "")).toBe(key);
  });
});
