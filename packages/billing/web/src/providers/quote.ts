import {
  BillingModel,
  BillingType,
  FOUNDING_OFFER,
  addVat,
  config,
  foundingPrice,
  isVatCharged,
} from "@workspace/billing";
import { db } from "@workspace/db/server";

import { isFoundingPeriod, previewFounding } from "./moyasar/founding";
import { addInterval } from "./moyasar/payment";

import type { PlanQuotes } from "./types";

/**
 * A plan price as published: SAR prices are before VAT and charged with it,
 * other currencies carry none (#902).
 */
export const priceOf = (
  cost: number,
  currency: string,
  isFounding: boolean,
) => {
  const net = isFounding ? foundingPrice(cost) : cost;
  if (!isVatCharged(currency)) return { net, vat: null, total: net };
  const total = addVat(net);
  return { net, vat: total - net, total };
};

/**
 * Every plan price the workspace would pay now (#1033). `discountsUsedSeat`:
 * whether the provider still gives a new checkout the founding price once
 * the seat is paid (Moyasar, inside the window; Stripe's coupon would run
 * past it, so it does not).
 */
export const quotePlansWith = async (
  referenceId: string,
  {
    invoiceTtlMs,
    discountsUsedSeat,
    currencies,
  }: {
    invoiceTtlMs: number;
    discountsUsedSeat: boolean;
    currencies: readonly string[];
  },
): Promise<PlanQuotes> => {
  const now = new Date();
  const { reason, seat } = await db.transaction((tx) =>
    previewFounding(tx, referenceId, { now, invoiceTtlMs }),
  );
  const quotes = config.plans.flatMap((plan) =>
    plan.variants.flatMap((variant) => {
      if (
        variant.custom ||
        variant.model !== BillingModel.RECURRING ||
        variant.type !== BillingType.FLAT ||
        !variant.cost ||
        !currencies.includes(variant.currency.toLowerCase())
      ) {
        return [];
      }
      const isFounding =
        reason === "granted" ||
        reason === "eligible" ||
        (discountsUsedSeat &&
          isFoundingPeriod(seat, plan.id, addInterval(now, variant.interval)));
      return [
        {
          variantId: variant.id,
          isFounding,
          ...priceOf(variant.cost, variant.currency, isFounding),
        },
      ];
    }),
  );
  const isUsed = !!seat?.startsAt;
  return {
    reason,
    months: FOUNDING_OFFER.months,
    planId: isUsed ? seat.planId : null,
    endsAt: isUsed ? seat.endsAt : null,
    isLostOnCancel: !discountsUsedSeat,
    quotes,
  };
};
