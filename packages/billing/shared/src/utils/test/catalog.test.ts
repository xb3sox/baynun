import { describe, expect, it } from "vitest";

import {
  FEATURES,
  FOUNDING_OFFER,
  PLAN_ENTITLEMENTS,
  TRIAL_DAYS,
  TRIAL_PLAN,
  config,
  isFoundingOfferOpen,
} from "../../config";
import { BillingPlan, RecurringInterval } from "../../types";
import { addVat } from "../price";

/** A plan's flat cost for one billing interval, in halalas. */
const costOf = (planId: string, interval: string) => {
  const variant = config.plans
    .find((plan) => plan.id === planId)
    ?.variants.find((v) => "interval" in v && v.interval === interval);
  return variant && "cost" in variant
    ? { cost: variant.cost, currency: variant.currency }
    : null;
};

/** The launch pricing the owner decided in #350, VAT-exclusive. */
describe("SAR catalog (#350)", () => {
  it("prices Free / Starter / Growth at 0 / 149 / 449 SAR a month", () => {
    expect(
      config.plans.map((plan) => [
        plan.id,
        costOf(plan.id, RecurringInterval.MONTH),
      ]),
    ).toEqual([
      [BillingPlan.FREE, { cost: 0, currency: "sar" }],
      [BillingPlan.STARTER, { cost: 14_900, currency: "sar" }],
      [BillingPlan.GROWTH, { cost: 44_900, currency: "sar" }],
    ]);
  });

  it("charges a year as 10 months (2 months free)", () => {
    for (const plan of [BillingPlan.STARTER, BillingPlan.GROWTH]) {
      expect(costOf(plan, RecurringInterval.YEAR)?.cost).toBe(
        costOf(plan, RecurringInterval.MONTH)!.cost * 10,
      );
    }
  });

  it("adds 15% VAT on top of the listed price", () => {
    expect(addVat(14_900)).toBe(17_135);
    expect(addVat(44_900)).toBe(51_635);
  });

  it("allows 50 / 500 / 2,000 conversations and 2 / 5 / 15 members", () => {
    expect(
      Object.values(PLAN_ENTITLEMENTS).map((limits) => [
        limits.plan,
        limits.maxMonthlyConversations,
        limits.maxMembers,
      ]),
    ).toEqual([
      [BillingPlan.FREE, 50, 2],
      [BillingPlan.STARTER, 500, 5],
      [BillingPlan.GROWTH, 2_000, 15],
    ]);
  });

  it("removes the badge on Growth only, as the plan features say", () => {
    for (const plan of Object.values(BillingPlan)) {
      expect(PLAN_ENTITLEMENTS[plan].allowHidePoweredBy).toBe(
        "NO_BRANDING" in FEATURES[plan],
      );
    }
    expect(PLAN_ENTITLEMENTS[BillingPlan.GROWTH].allowHidePoweredBy).toBe(true);
  });

  it("grants appointment requests on every plan (#1032)", () => {
    for (const plan of Object.values(BillingPlan)) {
      expect(Object.values(FEATURES[plan])).toContain("APPOINTMENTS");
    }
  });

  it("gives a 14-day trial of the top plan", () => {
    expect(TRIAL_DAYS).toBe(14);
    expect(TRIAL_PLAN).toBe(BillingPlan.GROWTH);
  });

  it("keeps Founding-50 open until 1 February 2027, Riyadh time", () => {
    expect(FOUNDING_OFFER).toMatchObject({
      percentOff: 50,
      stores: 50,
      months: 24,
    });
    expect(isFoundingOfferOpen(new Date("2027-01-31T20:59:59Z"))).toBe(true);
    expect(isFoundingOfferOpen(new Date("2027-01-31T21:00:00Z"))).toBe(false);
  });
});
