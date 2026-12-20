import { describe, expect, it } from "vitest";

import {
  FOUNDING_OFFER,
  PAID_CHECKOUT_ENABLED,
  VAT_RATE_BASIS_POINTS,
  config,
  isVatCharged,
} from "../../config";
import { RecurringInterval } from "../../types";
import { addVat, formatPrice, foundingPrice } from "../price";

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

  it("charges every paid SAR catalog price plus VAT", () => {
    const charges = config.plans.flatMap((plan) =>
      plan.variants.flatMap((v) =>
        !v.custom && "cost" in v && v.cost > 0 && isVatCharged(v.currency)
          ? [[v.id, addVat(v.cost)]]
          : [],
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

/** A plan's flat recurring cost for one interval, if it sells one. */
const costOf = (plan: (typeof config.plans)[number], interval: string) => {
  const variant = plan.variants.find(
    (v) => !v.custom && v.model === "recurring" && v.interval === interval,
  );
  return variant && "cost" in variant ? variant.cost : null;
};

describe("foundingPrice (#590)", () => {
  it("takes the Founding-50 percentage off, rounded to the halala", () => {
    expect(FOUNDING_OFFER.percentOff).toBe(50);
    expect(foundingPrice(14_900)).toBe(7_450);
    expect(foundingPrice(149_000)).toBe(74_500);
    expect(foundingPrice(0)).toBe(0);
    expect(foundingPrice(3)).toBe(2);
    expect(foundingPrice(1_000, 15)).toBe(850);
    expect(() => foundingPrice(-1)).toThrow(RangeError);
    expect(() => foundingPrice(1.5)).toThrow(RangeError);
  });

  it("applies to annual plans too: founding year = 10 x founding month", () => {
    for (const plan of config.plans) {
      const month = costOf(plan, RecurringInterval.MONTH);
      const year = costOf(plan, RecurringInterval.YEAR);
      if (!month || !year) continue;
      expect(foundingPrice(year)).toBe(foundingPrice(month) * 10);
      expect(foundingPrice(year)).toBeLessThan(year);
    }
  });
});

describe("formatPrice (#902)", () => {
  it("shows whole amounts bare and fractional ones to the cent", () => {
    expect(formatPrice({ amount: 3_900, currency: "usd" }, "en")).toBe("$39");
    expect(formatPrice({ amount: 1_950, currency: "usd" }, "en")).toBe(
      "$19.50",
    );
    expect(formatPrice({ amount: 7_450, currency: "sar" }, "en")).toMatch(
      /^SAR\s74\.50$/,
    );
  });
});
