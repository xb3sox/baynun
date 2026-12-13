import { describe, expect, it } from "vitest";

import { BillingPlan, SubscriptionStatus } from "@workspace/billing";

import { getPricingPlans } from "~/modules/billing/pricing/plans";

import { getPlanPickerState } from "./plan-picker-state";

const DAY = 24 * 60 * 60 * 1000;
const plans = getPricingPlans();

const period = ({
  status = SubscriptionStatus.ACTIVE,
  variantId = "starter-month-sar",
  startsInDays = -10,
  endsInDays = 20,
  store = "moyasar",
}: {
  status?: SubscriptionStatus;
  variantId?: string;
  startsInDays?: number;
  endsInDays?: number;
  store?: string;
} = {}) => ({
  status,
  variantId,
  store,
  periodStartsAt: new Date(Date.now() + startsInDays * DAY).toISOString(),
  periodEndsAt: new Date(Date.now() + endsInDays * DAY).toISOString(),
});

describe("getPlanPickerState (#95)", () => {
  it("offers every plan with no period", () => {
    expect(getPlanPickerState([], plans)).toEqual({ kind: "choose" });
  });

  it("offers upgrades from a live Starter period", () => {
    expect(getPlanPickerState([period()], plans)).toEqual({
      kind: "upgrade",
      currentPlanId: BillingPlan.STARTER,
    });
  });

  it("counts a trialing period as live", () => {
    expect(
      getPlanPickerState(
        [period({ status: SubscriptionStatus.TRIALING })],
        plans,
      ),
    ).toEqual({ kind: "upgrade", currentPlanId: BillingPlan.STARTER });
  });

  it("ignores an ended Moyasar row that still reads active", () => {
    expect(
      getPlanPickerState(
        [period({ startsInDays: -40, endsInDays: -10 })],
        plans,
      ),
    ).toEqual({ kind: "choose" });
  });

  it("hides the picker for a past_due period (the renewal notice pays it)", () => {
    expect(
      getPlanPickerState(
        [
          period({
            status: SubscriptionStatus.PAST_DUE,
            startsInDays: -32,
            endsInDays: -2,
          }),
        ],
        plans,
      ),
    ).toEqual({ kind: "hidden" });
  });

  it("upgrades from the highest live plan when several rows are active", () => {
    const rows = [
      period({ variantId: "growth-month-sar" }),
      period({ variantId: "starter-month-sar" }),
    ];
    expect(getPlanPickerState(rows, plans)).toEqual({
      kind: "upgrade",
      currentPlanId: BillingPlan.GROWTH,
    });
    expect(getPlanPickerState([...rows].reverse(), plans)).toEqual({
      kind: "upgrade",
      currentPlanId: BillingPlan.GROWTH,
    });
  });

  it("hides the picker for a live plan the config does not list", () => {
    expect(
      getPlanPickerState([period({ variantId: "retired-plan" })], plans),
    ).toEqual({ kind: "hidden" });
  });
});
