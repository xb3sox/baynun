import { describe, expect, it } from "vitest";

import {
  monthlyRevenue,
  monthlyRevenueSar,
  pricedVariant,
} from "../modules/admin/funnel/mrr";

describe("monthlyRevenue", () => {
  it("normalises recurring variants to a month", () => {
    expect(monthlyRevenue({ cost: 14_900, interval: "month" })).toBe(14_900);
    expect(monthlyRevenue({ cost: 149_000, interval: "year" })).toBe(12_417);
    expect(monthlyRevenue({ cost: 520, interval: "week" })).toBe(2_253);
  });

  it("counts one-time and unknown variants as zero", () => {
    expect(monthlyRevenue({ cost: 19_900 })).toBe(0);
    expect(monthlyRevenue({ cost: 100, interval: "decade" })).toBe(0);
    expect(monthlyRevenue(undefined)).toBe(0);
  });
});

describe("pricedVariant (#902)", () => {
  it("keeps each variant's own currency, so USD is not read as SAR", () => {
    expect(pricedVariant("starter-month-usd")).toEqual({
      cost: 3_900,
      interval: "month",
      currency: "usd",
    });
    expect(pricedVariant("growth-year-sar")).toEqual({
      cost: 449_000,
      interval: "year",
      currency: "sar",
    });
    expect(pricedVariant("nope")).toBeUndefined();
  });
});

describe("monthlyRevenueSar (#902)", () => {
  it("converts USD cents to SAR halalas at the configured rate", () => {
    expect(monthlyRevenueSar(pricedVariant("starter-month-usd"), 3.75)).toBe(
      14_625,
    );
    expect(monthlyRevenueSar(pricedVariant("starter-month-sar"), 3.75)).toBe(
      14_900,
    );
    expect(monthlyRevenueSar(pricedVariant("growth-year-usd"), 3.75)).toBe(
      Math.round(Math.round(119_000 / 12) * 3.75),
    );
  });

  it("counts an unknown currency or variant as zero, never as SAR", () => {
    expect(
      monthlyRevenueSar({ cost: 100, interval: "month", currency: "eur" }, 4),
    ).toBe(0);
    expect(monthlyRevenueSar(undefined, 3.75)).toBe(0);
  });
});
