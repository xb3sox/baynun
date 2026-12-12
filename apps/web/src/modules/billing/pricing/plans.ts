import {
  BillingModel,
  RecurringInterval,
  config,
  getPlanEntitlements,
} from "@workspace/billing";

import { CLAIM_FEATURES, claims } from "~/config/claims";

import type { BillingConfig, BillingPlan } from "@workspace/billing";
import type { Claims } from "~/config/claims";

/**
 * Whether /pricing is published (indexed and in the sitemap). Off until the
 * owner's margin check on the #136 models is done (#350); the page still
 * renders for direct links, with `noindex`.
 */
export const IS_PRICING_PUBLISHED: boolean = false;

/** One plan as the pricing page shows it; every number comes from config. */
export interface PricingPlan {
  readonly id: BillingPlan;
  readonly name: string;
  readonly description: string;
  readonly badge: string | null;
  readonly features: readonly string[];
  /** Conversations a month: the plan quota the product enforces (#491). */
  readonly monthlyConversations: number;
  /** Workspace members, owner included: the enforced member limit. */
  readonly members: number;
  /** Smallest currency unit (halalas), before VAT. */
  readonly monthly: number;
  readonly yearly: number | null;
  readonly currency: string;
}

const flatRecurringCost = (
  plan: BillingConfig["plans"][number],
  interval: (typeof RecurringInterval)[keyof typeof RecurringInterval],
) => {
  const variant = plan.variants.find(
    (v) =>
      !v.hidden &&
      !v.custom &&
      v.model === BillingModel.RECURRING &&
      v.interval === interval &&
      "cost" in v,
  );
  return variant && !variant.custom && "cost" in variant
    ? { cost: variant.cost, currency: variant.currency }
    : null;
};

/** A plan feature is shown only once the claim it depends on holds. */
const isClaimable = (feature: string, state: Claims) => {
  const flag = CLAIM_FEATURES[feature];
  return flag === undefined || state[flag];
};

export const getPricingPlans = (
  billing: BillingConfig = config,
  state: Claims = claims,
): PricingPlan[] =>
  billing.plans.flatMap((plan) => {
    const monthly = flatRecurringCost(plan, RecurringInterval.MONTH);
    if (!monthly) {
      return [];
    }
    const yearly = flatRecurringCost(plan, RecurringInterval.YEAR);
    return [
      {
        id: plan.id,
        name: plan.name,
        description: plan.description,
        badge: plan.badge,
        features: plan.features.filter((f) => isClaimable(f, state)),
        monthlyConversations: getPlanEntitlements(plan.id)
          .maxMonthlyConversations,
        members: getPlanEntitlements(plan.id).maxMembers,
        monthly: monthly.cost,
        yearly: yearly?.cost ?? null,
        currency: monthly.currency.toUpperCase(),
      },
    ];
  });

/** Months of the year a yearly price saves against paying monthly. */
export const freeMonthsPerYear = (plan: PricingPlan) =>
  plan.yearly && plan.monthly > 0
    ? Math.round(12 - plan.yearly / plan.monthly)
    : 0;
