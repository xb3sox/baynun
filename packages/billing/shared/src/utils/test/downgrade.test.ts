import { describe, expect, it } from "vitest";

import { billingConfigSchema } from "../../config/schema";
import { BillingModel, BillingPlan, BillingType } from "../../types";
import { findDowngradeVariant } from "../plan";

const flat = (id: string, cost: number, extra: object = {}) => ({
  id,
  cost,
  currency: "sar",
  type: BillingType.FLAT,
  model: BillingModel.RECURRING,
  interval: "month",
  ...extra,
});

const { plans } = billingConfigSchema.parse({
  plans: [
    {
      id: BillingPlan.FREE,
      name: "free",
      description: "free",
      features: [],
      variants: [flat("free-month", 0)],
    },
    {
      id: BillingPlan.STARTER,
      name: "premium",
      description: "premium",
      features: [],
      variants: [
        flat("pro-month", 9_900),
        flat("pro-month-usd", 900, { currency: "usd" }),
        flat("pro-month-hidden", 5_000, { hidden: true }),
        flat("pro-year", 99_000, { interval: "year" }),
      ],
    },
    {
      id: BillingPlan.GROWTH,
      name: "enterprise",
      description: "enterprise",
      features: [],
      variants: [
        flat("ent-month", 29_900),
        flat("ent-year", 299_000, { interval: "year" }),
        {
          id: "ent-custom",
          custom: true,
          label: "contact",
          href: "/contact",
          model: BillingModel.RECURRING,
          interval: "month",
        },
      ],
    },
  ],
  discounts: [],
});

describe("findDowngradeVariant (#585)", () => {
  it("offers the next lower paid plan in the same interval and currency", () => {
    expect(findDowngradeVariant("ent-month", plans)).toMatchObject({
      plan: { id: BillingPlan.STARTER },
      variant: { id: "pro-month", cost: 9_900 },
    });
    expect(findDowngradeVariant("ent-year", plans)?.variant.id).toBe(
      "pro-year",
    );
  });

  it("offers nothing from the lowest paid plan (Free is a cancel)", () => {
    expect(findDowngradeVariant("pro-month", plans)).toBeNull();
  });

  it("offers nothing for a custom, unknown or free variant", () => {
    expect(findDowngradeVariant("ent-custom", plans)).toBeNull();
    expect(findDowngradeVariant("nope", plans)).toBeNull();
    expect(findDowngradeVariant("free-month", plans)).toBeNull();
  });
});
