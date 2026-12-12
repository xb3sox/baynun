import { describe, expect, it } from "vitest";

import {
  PAID_CHECKOUT_ENABLED,
  VAT_RATE_BASIS_POINTS,
  config,
} from "../../config";
import { addVat } from "../price";

describe("addVat", () => {
  it("adds 15% VAT to a pre-VAT price, rounded to the halala", () => {
    expect(VAT_RATE_BASIS_POINTS).toBe(1500);
    expect(addVat(14_900)).toBe(17_135);
    expect(addVat(44_900)).toBe(51_635);
    expect(addVat(1)).toBe(1);
    expect(addVat(3)).toBe(3);
    expect(addVat(4)).toBe(5);
    expect(addVat(0)).toBe(0);
  });

  it("charges every paid catalog price plus VAT", () => {
    const charges = config.plans.flatMap((plan) =>
      plan.variants.flatMap((v) =>
        !v.custom && "cost" in v && v.cost > 0 ? [[v.id, addVat(v.cost)]] : [],
      ),
    );
    expect(charges).toEqual([
      ["starter-month-sar", 17_135],
      ["starter-year-sar", 171_350],
      ["growth-month-sar", 51_635],
      ["growth-year-sar", 516_350],
    ]);
  });
});

describe("PAID_CHECKOUT_ENABLED", () => {
  it("ships off until the owner turns payments on", () => {
    expect(PAID_CHECKOUT_ENABLED).toBe(false);
  });
});
