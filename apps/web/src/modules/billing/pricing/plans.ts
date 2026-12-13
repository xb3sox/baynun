import {
  BillingModel,
  RecurringInterval,
  addVat,
  config,
  foundingPrice,
  getPlanEntitlements,
  isFoundingOfferOpen,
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
  /** The variants checkout sells for each period (#590). */
  readonly variantIds: { readonly month: string; readonly year: string | null };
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
    ? { id: variant.id, cost: variant.cost, currency: variant.currency }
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
        variantIds: { month: monthly.id, year: yearly?.id ?? null },
      },
    ];
  });

/** Months of the year a yearly price saves against paying monthly. */
export const freeMonthsPerYear = (plan: PricingPlan) =>
  plan.yearly && plan.monthly > 0
    ? Math.round(12 - plan.yearly / plan.monthly)
    : 0;

/** One price as a card shows it, in halalas (#590). */
export interface PriceBreakdown {
  /** The catalog price, before VAT. */
  readonly net: number;
  /** What checkout charges: the price plus VAT. */
  readonly withVat: number;
  /** The Founding-50 price before VAT, while the offer is open. */
  readonly founding: number | null;
}

/**
 * The same rules for a month or a year: VAT on top, and the Founding-50
 * discount on either period while the offer takes new stores.
 */
export const priceBreakdown = (
  net: number,
  isFoundingOpen: boolean = isFoundingOfferOpen(),
): PriceBreakdown => ({
  net,
  withVat: addVat(net),
  founding: isFoundingOpen && net > 0 ? foundingPrice(net) : null,
});
