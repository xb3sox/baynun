import { describe, expect, it } from "vitest";

import { config, FOUNDING_OFFER } from "../../config";
import {
  getPlanEntitlements,
  MIN_GROSS_MARGIN_AT_FULL_USE,
  PLAN_ENTITLEMENTS,
  resolveEntitlements,
  TRIAL_DAYS,
  TRIAL_PLAN,
  trialEndsAtFrom,
  VOICE_COST_PER_MINUTE_USD,
} from "../../config/entitlements";
import { BillingPlan, RecurringInterval } from "../../types";

/** USD per month from a price in minor units (SAR already at the 3.75 peg). */
const perMonthUsd = (cents: number, interval: string) =>
  cents / 100 / (interval === RecurringInterval.YEAR ? 12 : 1);

describe("Billing Plan Entitlements", () => {
  it("defines monotonic entitlements across free, premium, and enterprise plans", () => {
    const free = PLAN_ENTITLEMENTS[BillingPlan.FREE];
    const premium = PLAN_ENTITLEMENTS[BillingPlan.STARTER];
    const enterprise = PLAN_ENTITLEMENTS[BillingPlan.GROWTH];

    expect(free.maxAgents).toBe(3);
    expect(free.maxMonthlyMessages).toBe(100);
    expect(free.allowTools).toBe(false);
    expect(free.allowScheduledResync).toBe(false);
    expect(free.allowHidePoweredBy).toBe(false);
    expect(free.defaultMonthlySpendCapUsd).toBe(5);
    expect(free.workspaceRequestsPerMinute).toBe(120);

    expect(premium.maxAgents).toBeGreaterThan(free.maxAgents);
    expect(premium.maxSourcesPerAgent).toBeGreaterThan(free.maxSourcesPerAgent);
    expect(premium.maxMonthlyMessages).toBeGreaterThan(free.maxMonthlyMessages);
    expect(premium.maxStorageBytes).toBeGreaterThan(free.maxStorageBytes);
    expect(premium.allowTools).toBe(true);
    expect(premium.allowScheduledResync).toBe(true);
    // #350: the badge comes off on Growth only.
    expect(premium.allowHidePoweredBy).toBe(false);
    expect(premium.defaultMonthlySpendCapUsd).toBeGreaterThanOrEqual(
      free.defaultMonthlySpendCapUsd,
    );
    expect(premium.workspaceRequestsPerMinute).toBeGreaterThan(
      free.workspaceRequestsPerMinute,
    );

    expect(enterprise.maxAgents).toBeGreaterThan(premium.maxAgents);
    expect(enterprise.maxSourcesPerAgent).toBeGreaterThan(
      premium.maxSourcesPerAgent,
    );
    expect(enterprise.maxMonthlyMessages).toBeGreaterThan(
      premium.maxMonthlyMessages,
    );
    expect(enterprise.maxStorageBytes).toBeGreaterThan(premium.maxStorageBytes);
    expect(enterprise.allowTools).toBe(true);
    expect(enterprise.allowScheduledResync).toBe(true);
    expect(enterprise.allowHidePoweredBy).toBe(true);
    expect(enterprise.defaultMonthlySpendCapUsd).toBeGreaterThan(
      premium.defaultMonthlySpendCapUsd,
    );
    expect(enterprise.workspaceRequestsPerMinute).toBeGreaterThan(
      premium.workspaceRequestsPerMinute,
    );
  });

  it("matches the approved conversation quotas and member limits (#71)", () => {
    expect(PLAN_ENTITLEMENTS[BillingPlan.FREE].maxMonthlyConversations).toBe(
      50,
    );
    expect(PLAN_ENTITLEMENTS[BillingPlan.STARTER].maxMonthlyConversations).toBe(
      500,
    );
    expect(PLAN_ENTITLEMENTS[BillingPlan.GROWTH].maxMonthlyConversations).toBe(
      2_000,
    );
    expect(PLAN_ENTITLEMENTS[BillingPlan.STARTER].maxMembers).toBeGreaterThan(
      PLAN_ENTITLEMENTS[BillingPlan.FREE].maxMembers,
    );
    expect(PLAN_ENTITLEMENTS[BillingPlan.GROWTH].maxMembers).toBeGreaterThan(
      PLAN_ENTITLEMENTS[BillingPlan.STARTER].maxMembers,
    );
  });

  it("keeps paid plans at or above 50% gross margin at full use at the Founding-50 price (#903)", () => {
    // Lowest monthly revenue per plan: every catalog variant (SAR pre-VAT at
    // the 3.75 peg, annual / 12) and the USD prices of #902 ($39 / $119,
    // annual = 10 x monthly), all at the Founding-50 discount.
    const usdMonthlyCents: Record<string, number> = {
      [BillingPlan.STARTER]: 3_900,
      [BillingPlan.GROWTH]: 11_900,
    };
    expect(MIN_GROSS_MARGIN_AT_FULL_USE).toBe(0.5);

    for (const plan of [BillingPlan.STARTER, BillingPlan.GROWTH]) {
      const catalogPlan = config.plans.find(({ id }) => id === plan);
      const usdCents = usdMonthlyCents[plan] ?? 0;
      const revenuesUsd = [
        perMonthUsd(usdCents, RecurringInterval.MONTH),
        perMonthUsd(usdCents * 10, RecurringInterval.YEAR),
        ...(catalogPlan?.variants ?? []).flatMap((variant) =>
          "cost" in variant && "interval" in variant
            ? [perMonthUsd(variant.cost / 3.75, variant.interval)]
            : [],
        ),
      ];
      expect(revenuesUsd.length).toBe(4);
      const foundingUsd =
        (Math.min(...revenuesUsd) * (100 - FOUNDING_OFFER.percentOff)) / 100;
      const limits = PLAN_ENTITLEMENTS[plan];
      const fullUseCostUsd =
        limits.defaultMonthlySpendCapUsd +
        limits.maxMonthlyVoiceMinutes * VOICE_COST_PER_MINUTE_USD;

      expect(limits.defaultMonthlySpendCapUsd).toBeLessThanOrEqual(foundingUsd);
      expect(fullUseCostUsd).toBeLessThanOrEqual(
        foundingUsd * (1 - MIN_GROSS_MARGIN_AT_FULL_USE),
      );
    }
  });

  it("gives a free workspace the trial plan's limits until its trial ends", () => {
    const now = new Date("2026-12-08T12:00:00Z");
    const ends = trialEndsAtFrom(now);
    expect(ends.getTime() - now.getTime()).toBe(TRIAL_DAYS * 86_400_000);
    expect(TRIAL_DAYS).toBe(14);

    expect(
      resolveEntitlements({ plan: BillingPlan.FREE, trialEndsAt: ends, now }),
    ).toEqual({
      limits: PLAN_ENTITLEMENTS[TRIAL_PLAN],
      trial: { endsAt: ends, isActive: true },
    });

    const after = new Date(ends.getTime() + 1);
    expect(
      resolveEntitlements({
        plan: BillingPlan.FREE,
        trialEndsAt: ends,
        now: after,
      }),
    ).toEqual({
      limits: PLAN_ENTITLEMENTS[BillingPlan.FREE],
      trial: { endsAt: ends, isActive: false },
    });

    // A paid plan wins over the trial; no trial means plain plan limits.
    expect(
      resolveEntitlements({
        plan: BillingPlan.STARTER,
        trialEndsAt: ends,
        now,
      }).limits,
    ).toEqual(PLAN_ENTITLEMENTS[BillingPlan.STARTER]);
    expect(
      resolveEntitlements({ plan: BillingPlan.FREE, trialEndsAt: null, now }),
    ).toEqual({ limits: PLAN_ENTITLEMENTS[BillingPlan.FREE], trial: null });
  });

  it("resolves known plans and defaults unknown or missing plans to free", () => {
    expect(getPlanEntitlements(BillingPlan.STARTER)).toEqual(
      PLAN_ENTITLEMENTS[BillingPlan.STARTER],
    );
    expect(getPlanEntitlements(BillingPlan.GROWTH)).toEqual(
      PLAN_ENTITLEMENTS[BillingPlan.GROWTH],
    );
    expect(getPlanEntitlements(BillingPlan.FREE)).toEqual(
      PLAN_ENTITLEMENTS[BillingPlan.FREE],
    );
    expect(getPlanEntitlements("unknown")).toEqual(
      PLAN_ENTITLEMENTS[BillingPlan.FREE],
    );
    expect(getPlanEntitlements(null)).toEqual(
      PLAN_ENTITLEMENTS[BillingPlan.FREE],
    );
    expect(getPlanEntitlements(undefined)).toEqual(
      PLAN_ENTITLEMENTS[BillingPlan.FREE],
    );
  });
});
