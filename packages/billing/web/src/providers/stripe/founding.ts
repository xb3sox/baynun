import dayjs from "dayjs";

import { FOUNDING_OFFER } from "@workspace/billing";
import { and, eq, isNull } from "@workspace/db";
import { foundingSeat } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import {
  foundingSeatOf,
  planOfVariant,
  reserveFoundingCheckout,
  takeSeat,
} from "../moyasar/founding";
import { stripe } from "./sdk";

/**
 * Founding-50 on Stripe (#942), with the same seats as Moyasar (#689): a
 * checkout reserves a seat through `reserveFoundingCheckout`, and an
 * eligible one carries its plan's coupon, which the owner creates in Stripe
 * (docs/runbooks/go-live.md): `FOUNDING_OFFER.percentOff`% off, repeating
 * for `FOUNDING_OFFER.months` months, applying only to that plan's product.
 * Stripe applies it to every invoice in that window, monthly or yearly,
 * then the subscription renews at list price. A seat is locked to its plan
 * (`isFoundingPeriod`): after a plan change in the portal the coupon no
 * longer applies. The paid checkout starts the seat.
 */
export const foundingCouponId = (planId: string) => `founding-50-${planId}`;

/** Checkout session metadata key holding the founding variant id. */
export const FOUNDING_METADATA_KEY = "founding";

/** Stripe Checkout's longest session; a reservation is payable as long. */
export const CHECKOUT_TTL_MS = 24 * 60 * 60 * 1000;

/** Stripe refuses a session expiring sooner than 30 minutes (plus slack). */
const MIN_CHECKOUT_TTL_MS = 31 * 60 * 1000;

/**
 * Reserves a Founding-50 seat for a checkout of a recurring variant. Returns
 * when its checkout must expire, or null at list price. Only a new or held
 * reservation gets the coupon: a seat started earlier has less than the
 * coupon's 24 months left, so it is not discounted here.
 */
export const reserveStripeFounding = async (
  referenceId: string,
  variantId: string,
  interval: "day" | "week" | "month" | "year",
  now: Date = new Date(),
): Promise<{ planId: string; expiresAt: Date } | null> => {
  const planId = planOfVariant(variantId);
  if (!planId) return null;
  const quote = await db.transaction((tx) =>
    reserveFoundingCheckout(tx, referenceId, variantId, {
      now,
      periodEndsAt: dayjs(now).add(1, interval).toDate(),
      invoiceTtlMs: CHECKOUT_TTL_MS,
    }),
  );
  if (!quote.isFounding || !quote.payableUntil) return null;
  return {
    planId,
    expiresAt: new Date(
      Math.max(
        quote.payableUntil.getTime(),
        now.getTime() + MIN_CHECKOUT_TTL_MS,
      ),
    ),
  };
};

/**
 * A founding checkout was paid: the workspace's reserved seat starts now,
 * for `FOUNDING_OFFER.months` months, on the plan bought. A seat already
 * started keeps its start. A reservation released before this payment
 * arrived (a late webhook, a delayed payment method) takes a free seat
 * again; with none left (or no claimable store), the coupon is removed:
 * the period paid keeps its price and renewals are at list price, as on
 * Moyasar (#689).
 */
export const startStripeFoundingSeat = async ({
  referenceId,
  sessionId,
  subscriptionId,
  variantId,
  paidAt,
}: {
  referenceId: string;
  sessionId: string;
  subscriptionId: string | null;
  variantId: string;
  paidAt: Date;
}) => {
  const planId = planOfVariant(variantId);
  if (!planId) return;
  const hasSeat = await db.transaction(async (tx) => {
    const start = () =>
      tx
        .update(foundingSeat)
        .set({
          planId,
          attemptId: sessionId,
          startsAt: paidAt,
          endsAt: dayjs(paidAt).add(FOUNDING_OFFER.months, "month").toDate(),
        })
        .where(
          and(
            eq(foundingSeat.workspaceId, referenceId),
            isNull(foundingSeat.startsAt),
          ),
        )
        .returning({ seat: foundingSeat.seat });
    if ((await start()).length) return true;
    if (await foundingSeatOf(tx, referenceId)) return true; // started
    const taken = await takeSeat(tx, referenceId, planId, paidAt);
    if (!taken) return false;
    // A concurrent delivery may have started the seat it returns.
    if (taken.startsAt || (await start()).length) return true;
    return !!(await foundingSeatOf(tx, referenceId))?.startsAt;
  });
  if (hasSeat || !subscriptionId) return;
  logger.error(
    `[stripe] founding checkout ${sessionId} paid with no seat to take; coupon removed, renewals at list price`,
  );
  await stripe().subscriptions.deleteDiscount(subscriptionId);
};
