import {
  RecurringInterval,
  findVariantById,
  foundingPrice,
} from "@workspace/billing";
import {
  isFoundingPeriod,
  planOfVariant,
} from "@workspace/billing-web/moyasar";

import type { SelectFoundingSeat } from "@workspace/db/schema";

interface PricedVariant {
  cost?: number;
  interval?: string;
}

const MONTHS_PER_INTERVAL: Record<string, number> = {
  [RecurringInterval.DAY]: 12 / 365,
  [RecurringInterval.WEEK]: 12 / 52,
  [RecurringInterval.MONTH]: 1,
  [RecurringInterval.YEAR]: 12,
};

/**
 * Monthly recurring revenue of one variant, in the config's minor unit
 * (halalas). One-time and unknown variants add nothing.
 */
export const monthlyRevenue = (variant: PricedVariant | undefined) => {
  const months = variant?.interval
    ? MONTHS_PER_INTERVAL[variant.interval]
    : undefined;
  if (!variant?.cost || !months) return 0;
  return Math.round(variant.cost / months);
};

/**
 * A variant's config price with its own currency (#902): plans sell in SAR
 * (halalas) and USD (cents), so a cost is never read without its currency.
 */
export const pricedVariant = (variantId: string) => {
  const variant = findVariantById(variantId);
  if (!variant || !("cost" in variant) || typeof variant.cost !== "number") {
    return undefined;
  }
  return {
    cost: variant.cost,
    interval: "interval" in variant ? variant.interval : undefined,
    currency: variant.currency.toLowerCase(),
  };
};

/**
 * What a store pays for a period of a variant ending at `periodEndsAt`: the
 * Founding-50 price while billing's own rule gives it (a paid seat, the same
 * plan, inside the window), else the list price (#1081).
 */
export const paidVariant = (
  variantId: string,
  seat: SelectFoundingSeat | null,
  periodEndsAt: Date,
) => {
  const priced = pricedVariant(variantId);
  return priced &&
    isFoundingPeriod(seat, planOfVariant(variantId), periodEndsAt)
    ? { ...priced, cost: foundingPrice(priced.cost) }
    : priced;
};

/**
 * Monthly revenue of one variant in SAR halalas (#902): SAR as is, USD
 * cents at `sarPerUsd` (`BILLING_SAR_PER_USD`); any other currency adds
 * nothing rather than being read as SAR.
 */
export const monthlyRevenueSar = (
  variant: ReturnType<typeof pricedVariant>,
  sarPerUsd: number,
) => {
  const minor = monthlyRevenue(variant);
  if (variant?.currency === "sar") return minor;
  if (variant?.currency === "usd") return Math.round(minor * sarPerUsd);
  return 0;
};
