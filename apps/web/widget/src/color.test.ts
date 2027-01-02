import { describe, expect, it } from "vitest";

import { brandFill, contrastRatio, textOn } from "./color";

const reads = (fill: string) => contrastRatio(fill, textOn(fill));
const hex = (value: number) => value.toString(16).padStart(2, "0");

describe("brand fill", () => {
  it("keeps a colour that already carries white or ink", () => {
    for (const brand of [
      "#2b2788",
      "#facc15",
      "#1f2937",
      "#ffffff",
      "#000000",
      "#767676",
    ]) {
      expect(brandFill(brand)).toBe(brand);
    }
    // As the owner typed it, capitals too.
    expect(brandFill("#2B2788")).toBe("#2B2788");
  });

  it("darkens a mid-tone that carries neither, by 6%", () => {
    expect(reads("#777777")).toBeLessThan(4.5);
    expect(brandFill("#777777")).toBe("#707070");
    expect(textOn("#707070")).toBe("#ffffff");
    expect(reads("#707070")).toBeGreaterThanOrEqual(4.5);
  });

  it("is readable for every colour", () => {
    const steps = Array.from({ length: 35 }, (_, i) =>
      Math.min(255, Math.round(i * 7.5)),
    );
    const unreadable: string[] = [];
    for (const r of steps) {
      for (const g of steps) {
        for (const b of steps) {
          const fill = brandFill(`#${hex(r)}${hex(g)}${hex(b)}`);
          if (reads(fill) < 4.5) unreadable.push(fill);
        }
      }
    }
    expect(unreadable).toEqual([]);
  });
});
