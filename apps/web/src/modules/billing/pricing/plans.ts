import {
  BillingModel,
  Currency,
  RecurringInterval,
  addVat,
  config,
  currencyForCountry,
  foundingPrice,
  getPlanEntitlements,
  isFoundingOfferOpen,
  isVatCharged,
} from "@workspace/billing";

import { CLAIM_FEATURES, claims } from "~/config/claims";

import type { BillingConfig, BillingPlan } from "@workspace/billing";
import type { Claims } from "~/config/claims";

/**
 * Whether /pricing is published (indexed, in the sitemap, with prices).
 * Follows `claims.pricesPublished` (margin check #350, owner approval #121).
 */
export const IS_PRICING_PUBLISHED: boolean = claims.pricesPublished;

/** One plan as the pricing page shows it; every number comes from config. */
export interface PricingPlan {
  readonly id: BillingPlan;
  readonly name: string;
  readonly description: string;
  readonly badge: string | null;
  readonly features: readonly string[];
  /** Conversations a month: the plan quota the product enforces (#491). */
  readonly monthlyConversations: number;
  /** AI replies a month: the message cap the product enforces (#1160). */
  readonly monthlyAiReplies: number;
  /** Workspace members, owner included: the enforced member limit. */
  readonly members: number;
  /** Smallest currency unit (halalas or cents), before any VAT. */
  readonly monthly: number;
  readonly yearly: number | null;
  readonly currency: string;
  /** The variants checkout sells for each period (#590). */
  readonly variantIds: { readonly month: string; readonly year: string | null };
}

const flatRecurringCost = (
  plan: BillingConfig["plans"][number],
  interval: (typeof RecurringInterval)[keyof typeof RecurringInterval],
  currency: Currency,
) => {
  const variant = plan.variants.find(
    (v) =>
      !v.hidden &&
      !v.custom &&
      v.model === BillingModel.RECURRING &&
      v.interval === interval &&
      v.currency.toLowerCase() === currency &&
      "cost" in v,
  );
  return variant && !variant.custom && "cost" in variant
    ? { id: variant.id, cost: variant.cost, currency: variant.currency }
    : null;
};

/** The plan features to show: one that states a claim only while it holds. */
export const getShownFeatures = (
  features: readonly string[],
  state: Claims = claims,
) =>
  features.filter((feature) => {
    const flag = CLAIM_FEATURES[feature];
    return flag === undefined || state[flag];
  });

/** Plans priced in one currency (#902); SAR unless asked otherwise. */
export const getPricingPlans = (
  billing: BillingConfig = config,
  state: Claims = claims,
  currency: Currency = Currency.SAR,
): PricingPlan[] =>
  billing.plans.flatMap((plan) => {
    const monthly = flatRecurringCost(plan, RecurringInterval.MONTH, currency);
    if (!monthly) {
      return [];
    }
    const yearly = flatRecurringCost(plan, RecurringInterval.YEAR, currency);
    return [
      {
        id: plan.id,
        name: plan.name,
        description: plan.description,
        badge: plan.badge,
        features: getShownFeatures(plan.features, state),
        monthlyConversations: getPlanEntitlements(plan.id)
          .maxMonthlyConversations,
        monthlyAiReplies: getPlanEntitlements(plan.id).maxMonthlyMessages,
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

/** One price as a card shows it, in the minor unit (#590). */
export interface PriceBreakdown {
  /** The catalog price, before VAT. */
  readonly net: number;
  /** What checkout charges: the price plus VAT; null where none is added. */
  readonly withVat: number | null;
  /** The Founding-50 price before VAT, while the offer is open. */
  readonly founding: number | null;
}

/**
 * The same rules for a month or a year and either currency: VAT on top of
 * SAR only (#902), and the Founding-50 discount on either period while the
 * offer takes new stores.
 */
export const priceBreakdown = (
  net: number,
  isFoundingOpen: boolean = isFoundingOfferOpen(),
  currency: string = Currency.SAR,
): PriceBreakdown => ({
  net,
  withVat: isVatCharged(currency) ? addVat(net) : null,
  founding: isFoundingOpen && net > 0 ? foundingPrice(net) : null,
});

/** The `?currency=` values the manual switch writes. */
const isCurrency = (value: string): value is Currency =>
  (Object.values(Currency) as string[]).includes(value);

/**
 * The currency the pricing page and checkout show (#902): the visitor's
 * manual choice (`?currency=`), else SAR in Saudi Arabia and USD elsewhere.
 */
export const resolvePricingCurrency = ({
  requested,
  country,
}: {
  requested?: string | string[] | null;
  country?: string | null;
}): Currency => {
  const value = (Array.isArray(requested) ? requested[0] : requested)
    ?.trim()
    .toLowerCase();
  return value && isCurrency(value) ? value : currencyForCountry(country);
};
