import { describe, expect, it } from "vitest";

import {
  Currency,
  FOUNDING_OFFER,
  config,
  currencyForCountry,
  isVatCharged,
  planVariants,
} from "../../config";
import {
  BillingPlan,
  RecurringInterval,
  SubscriptionStatus,
} from "../../types";
import { calculateRecurringDiscount } from "../discount";
import {
  findDowngradeVariant,
  findPlanByVariantId,
  findVariantById,
  getActivePlan,
} from "../plan";
import { foundingPrice } from "../price";

const cost = (id: string) => {
  const variant = findVariantById(id);
  return variant && "cost" in variant
    ? { cost: variant.cost, currency: variant.currency }
    : null;
};

/** The plan a single active subscription to `variantId` grants. */
const active = (variantId: string) =>
  getActivePlan({
    subscriptions: [{ status: SubscriptionStatus.ACTIVE, variantId }],
  });

/** USD beside SAR (#902): owner decision 2026-12-19, no VAT on USD. */
describe("USD catalog (#902)", () => {
  it("prices Starter / Growth at $39 / $119 a month and 10x a year", () => {
    expect(
      [
        "starter-month-usd",
        "starter-year-usd",
        "growth-month-usd",
        "growth-year-usd",
      ].map(cost),
    ).toEqual([
      { cost: 3_900, currency: "usd" },
      { cost: 39_000, currency: "usd" },
      { cost: 11_900, currency: "usd" },
      { cost: 119_000, currency: "usd" },
    ]);
  });

  it("derives every annual price as 10 x monthly, in each currency", () => {
    for (const plan of [BillingPlan.STARTER, BillingPlan.GROWTH]) {
      for (const currency of Object.values(Currency)) {
        const [month, year] = planVariants(plan, currency);
        expect(month?.interval).toBe(RecurringInterval.MONTH);
        expect(year?.cost).toBe(month.cost * 10);
      }
    }
  });

  it("keeps a Free variant in each currency", () => {
    expect(cost("free-month-sar")).toEqual({ cost: 0, currency: "sar" });
    expect(cost("free-month-usd")).toEqual({ cost: 0, currency: "usd" });
  });

  it("charges VAT on SAR only", () => {
    expect(isVatCharged("sar")).toBe(true);
    expect(isVatCharged("SAR")).toBe(true);
    expect(isVatCharged("usd")).toBe(false);
  });

  it("only uses ids the schema accepts (unique variant ids)", () => {
    const ids = config.plans.flatMap((p) => p.variants.map((v) => v.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("currencyForCountry (#902)", () => {
  it("is SAR inside Saudi Arabia and USD outside", () => {
    expect(currencyForCountry("SA")).toBe("sar");
    expect(currencyForCountry("US")).toBe("usd");
    expect(currencyForCountry("AE")).toBe("usd");
  });

  it("falls back to SAR when the country is unknown", () => {
    expect(currencyForCountry(null)).toBe("sar");
    expect(currencyForCountry(undefined)).toBe("sar");
  });
});

describe("one plan in two currencies (#902)", () => {
  it("maps the USD and SAR variants of a plan to the same plan", () => {
    for (const plan of [BillingPlan.STARTER, BillingPlan.GROWTH]) {
      for (const interval of ["month", "year"]) {
        expect(findPlanByVariantId(`${plan}-${interval}-usd`).plan?.id).toBe(
          plan,
        );
        expect(findPlanByVariantId(`${plan}-${interval}-sar`).plan?.id).toBe(
          plan,
        );
      }
    }
  });

  it("grants the same plan from a USD or a SAR subscription", () => {
    expect(active("growth-year-usd")).toBe(BillingPlan.GROWTH);
    expect(active("growth-year-usd")).toBe(active("growth-year-sar"));
    expect(active("starter-month-usd")).toBe(active("starter-month-sar"));
  });

  it("offers a downgrade in the subscription's own currency", () => {
    expect(findDowngradeVariant("growth-month-usd")?.variant.id).toBe(
      "starter-month-usd",
    );
    expect(findDowngradeVariant("growth-year-sar")?.variant.id).toBe(
      "starter-year-sar",
    );
  });

  it("compares a yearly saving against the same currency's monthly price", () => {
    const usdYear = findVariantById("starter-year-usd")!;
    const sarYear = findVariantById("starter-year-sar")!;
    const usd = calculateRecurringDiscount(usdYear);
    const sar = calculateRecurringDiscount(sarYear);
    expect(usd?.original.id).toBe("starter-month-usd");
    expect(usd?.original.cost).toBe(3_900 * 12);
    expect(sar?.original.id).toBe("starter-month-sar");
    expect(usd?.percentage).toBe(sar?.percentage);
    expect(
      calculateRecurringDiscount(findVariantById("growth-month-usd")!),
    ).toBeNull();
  });
});

describe("Founding-50 on USD (#902)", () => {
  it("takes the same percentage off USD as off SAR, month and year", () => {
    expect(FOUNDING_OFFER.percentOff).toBe(50);
    expect(foundingPrice(3_900)).toBe(1_950);
    expect(foundingPrice(39_000)).toBe(19_500);
    expect(foundingPrice(11_900)).toBe(5_950);
    expect(foundingPrice(119_000)).toBe(foundingPrice(11_900) * 10);
  });
});
