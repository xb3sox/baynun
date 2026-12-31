import {
  RecurringInterval,
  findVariantById,
  foundingPrice,
} from "@workspace/billing";
import {
  FOUNDING_END_MARGIN_MS,
  RESERVATION_TTL_MS,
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

/** What billing knows about a subscription's Founding-50 price. */
export interface FoundingPeriod {
  seat: SelectFoundingSeat | null;
  /** When the subscription was first stored. */
  createdAt: Date;
  /** End of the subscription's current period. */
  periodEndsAt: Date;
  store: string;
  /** Ended by the refund of a payment made at the founding price. */
  isRefundedFounding?: boolean;
}

/**
 * Whether a subscription can have got the discount. Stripe gives it only to a
 * checkout opened before the seat started, payable for `RESERVATION_TTL_MS`;
 * one made later (cancelled, then bought again) pays list. Which checkout got
 * the coupon is not stored, so inside that time it counts at the lower price.
 * Moyasar has a row per period and prices each by the seat.
 */
const canBeDiscounted = (
  startsAt: Date,
  { createdAt, store }: FoundingPeriod,
) =>
  store === "moyasar" ||
  createdAt.getTime() <= startsAt.getTime() + RESERVATION_TTL_MS;

/**
 * The time, `[from, to)`, in which a subscription of `variantId` pays the
 * Founding-50 price: from its paid seat's start to the window's end plus the
 * allowance for a last period ending a few days late, on the seat's plan.
 * Null: never (#1081).
 *
 * Which period was the last discounted one is not stored, and a Stripe
 * renewal overwrites the current one, so the allowance always counts in full:
 * a renewal never changes a past report or counts discounted days at list. It
 * can understate each store once, by up to 7 days of the discount.
 *
 * A full refund frees the seat (#984) and the store may take a new one, so a
 * subscription ended by the refund of a founding payment does not ask the
 * seat: its last payment was discounted, so all before it were.
 */
const foundingSpan = (variantId: string, period: FoundingPeriod) => {
  const { seat, createdAt, periodEndsAt, store } = period;
  if (period.isRefundedFounding) return { from: createdAt, to: periodEndsAt };
  const planId = planOfVariant(variantId);
  if (!seat?.startsAt || !seat.endsAt || seat.planId !== planId) return null;
  if (!canBeDiscounted(seat.startsAt, period)) return null;
  // Moyasar charges list for a whole period reaching past the window; Stripe
  // bills back only the time after it.
  if (store === "moyasar" && !isFoundingPeriod(seat, planId, periodEndsAt)) {
    return null;
  }
  return {
    from: seat.startsAt,
    to: new Date(seat.endsAt.getTime() + FOUNDING_END_MARGIN_MS),
  };
};

const atFoundingPrice = (priced: ReturnType<typeof pricedVariant>) =>
  priced && { ...priced, cost: foundingPrice(priced.cost) };

/**
 * What a store pays for `variantId` at the moment `at`.
 *
 * Known limit of this internal figure: a list-price period overlapping a new
 * seat counts at the founding price until that period or seat ends.
 */
export const paidVariant = (
  variantId: string,
  period: FoundingPeriod,
  at: Date,
) => {
  const priced = pricedVariant(variantId);
  const span = foundingSpan(variantId, period);
  return span && span.from <= at && at < span.to
    ? atFoundingPrice(priced)
    : priced;
};

/** `[from, to)` cut where the price changes, each part with its own price. */
export const paidSegments = (
  variantId: string,
  period: FoundingPeriod,
  { from, to }: { from: Date; to: Date },
) => {
  const list = pricedVariant(variantId);
  const span = foundingSpan(variantId, period);
  if (!span) return [{ priced: list, from, to }];
  const clamp = (at: Date) =>
    new Date(Math.min(Math.max(at.getTime(), from.getTime()), to.getTime()));
  const start = clamp(span.from);
  const end = clamp(span.to);
  return [
    { priced: list, from, to: start },
    { priced: atFoundingPrice(list), from: start, to: end },
    { priced: list, from: end, to },
  ].filter((part) => part.from < part.to);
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
