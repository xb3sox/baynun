import dayjs from "dayjs";

import { FOUNDING_OFFER } from "@workspace/billing";
import { getCustomerByExternalId } from "@workspace/billing/server";
import { and, eq, isNotNull, isNull } from "@workspace/db";
import { foundingSeat } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import {
  FOUNDING_END_MARGIN_MS,
  RESERVATION_TTL_MS,
  fillSeatIdentity,
  foundingSeatOf,
  planOfVariant,
  reserveFoundingCheckout,
  takeSeat,
} from "../moyasar/founding";
import { sumRefunds } from "./refund-state";
import { stripe } from "./sdk";

import type { Stripe } from "stripe";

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

/** Paid invoice metadata key holding the id of its founding true-up. */
export const TRUE_UP_METADATA_KEY = "founding_true_up";

/** Stripe Checkout's longest session; a reservation is payable as long. */
export const CHECKOUT_TTL_MS = RESERVATION_TTL_MS;

/** Stripe refuses a session expiring sooner than 30 minutes (plus slack). */
const MIN_CHECKOUT_TTL_MS = 31 * 60 * 1000;

/**
 * Reserves a Founding-50 seat for a checkout of a recurring variant. Returns
 * when its checkout must expire, or null at list price. Only a new or held
 * reservation gets the coupon: a seat started earlier has less than the
 * coupon's 24 months left, so it is not discounted here. `checkPrice` runs
 * inside the reservation: when it throws, no seat is taken.
 */
export const reserveStripeFounding = async (
  referenceId: string,
  variantId: string,
  interval: "day" | "week" | "month" | "year",
  now: Date = new Date(),
  checkPrice: (isFounding: boolean) => void = () => undefined,
): Promise<{ planId: string; expiresAt: Date } | null> => {
  const planId = planOfVariant(variantId);
  if (!planId) {
    checkPrice(false);
    return null;
  }
  const quote = await db.transaction(async (tx) => {
    const reserved = await reserveFoundingCheckout(tx, referenceId, variantId, {
      now,
      periodEndsAt: dayjs(now).add(1, interval).toDate(),
      invoiceTtlMs: CHECKOUT_TTL_MS,
    });
    checkPrice(reserved.isFounding && !!reserved.payableUntil);
    return reserved;
  });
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
    if ((await start()).length) {
      await fillSeatIdentity(tx, referenceId);
      return true;
    }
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

/** What became of a subscription's payments; credit used is money kept. */
const paymentsOf = async (
  subscriptionId: string,
): Promise<"none" | "kept" | "refunded"> => {
  let hasPaid = false;
  for await (const invoice of stripe().invoices.list({
    subscription: subscriptionId,
    status: "paid",
    limit: 100,
  })) {
    if (invoice.total <= 0) continue;
    if (invoice.amount_paid < invoice.total) return "kept";
    if ((await sumRefunds(invoice.id)).total < invoice.amount_paid) {
      return "kept";
    }
    hasPaid = true;
  }
  return hasPaid ? "refunded" : "none";
};

/**
 * Whether a subscription is over and every payment of it was returned. Only
 * `canceled` counts: one set to cancel at its period's end can be resumed,
 * still at the founding price.
 */
export const isCancelledAndRefunded = async (
  subscription: Stripe.Subscription,
) =>
  subscription.status === "canceled" &&
  (await paymentsOf(subscription.id)) === "refunded";

/** Whether a subscription has, or had and paid for, the founding price. */
const holdsFounding = async ({ id, status, metadata }: Stripe.Subscription) => {
  if (!metadata?.[FOUNDING_METADATA_KEY]) return false;
  if (status === "incomplete" || status === "incomplete_expired") return false;
  return status !== "canceled" || (await paymentsOf(id)) === "kept";
};

/** The checkout session that started a subscription. */
const findSessionId = async (subscriptionId: string) => {
  const { data } = await stripe().checkout.sessions.list({
    subscription: subscriptionId,
    limit: 1,
  });
  return data[0]?.id;
};

/**
 * A founding store got all its money back and its subscription is over: it
 * did not pay, so its seat goes back to the 50, as on Moyasar (#984). Found
 * by the checkout that started it, so a newer seat of the store stays. A
 * store that paid twice keeps the seat for its other founding subscription,
 * which still renews at the discount.
 */
export const releaseRefundedStripeSeat = async (
  subscription: Stripe.Subscription,
) => {
  if (!subscription.metadata?.[FOUNDING_METADATA_KEY]) return;
  if (!(await isCancelledAndRefunded(subscription))) return;
  const sessionId = await findSessionId(subscription.id);
  if (!sessionId) return;
  const isItsSeat = and(
    eq(foundingSeat.attemptId, sessionId),
    isNotNull(foundingSeat.startsAt),
  );

  for await (const other of stripe().subscriptions.list({
    customer:
      typeof subscription.customer === "string"
        ? subscription.customer
        : subscription.customer.id,
    status: "all",
    limit: 100,
  })) {
    if (other.id === subscription.id || !(await holdsFounding(other))) continue;
    const otherSessionId = await findSessionId(other.id);
    if (!otherSessionId) continue;
    await db
      .update(foundingSeat)
      .set({ attemptId: otherSessionId })
      .where(isItsSeat);
    // It may have been refunded meanwhile, before it had the seat.
    await releaseRefundedStripeSeat(
      await stripe().subscriptions.retrieve(other.id),
    );
    return;
  }

  const released = await db
    .delete(foundingSeat)
    .where(isItsSeat)
    .returning({ seat: foundingSeat.seat });
  for (const { seat } of released) {
    logger.info(
      `[stripe] founding seat ${seat} released: subscription ${subscription.id} cancelled and refunded`,
    );
  }
};

/**
 * The founding discount on a paid invoice's time past the seat's window
 * (#942): a monthly -> yearly switch in the portal, or a yearly renewal,
 * can bill a period ending after month 24 while the coupon still runs.
 * Stripe has already charged that invoice, so the discount on the time
 * after `seat.endsAt` is billed back pro rata on a new invoice and the
 * coupon is removed (later invoices at list price). Periods ending within
 * `FOUNDING_END_MARGIN_MS` of the window stay founding, as on Moyasar.
 * Returns the amount billed back (0 when none).
 */
export const trueUpFoundingInvoice = async (
  invoice: Stripe.Invoice,
): Promise<number> => {
  const details = invoice.parent?.subscription_details;
  const subscriptionId =
    typeof details?.subscription === "string"
      ? details.subscription
      : details?.subscription?.id;
  const customerId =
    typeof invoice.customer === "string"
      ? invoice.customer
      : invoice.customer?.id;
  if (
    !invoice.id ||
    !subscriptionId ||
    !customerId ||
    !details?.metadata?.[FOUNDING_METADATA_KEY]
  ) {
    return 0;
  }
  const customer = await getCustomerByExternalId(customerId);
  if (!customer) return 0;
  const seat = await db.transaction((tx) =>
    foundingSeatOf(tx, customer.referenceId),
  );
  if (!seat?.endsAt) return 0;

  const amount = overDiscount(invoice.lines.data, seat.endsAt.getTime());
  if (amount <= 0) return 0;

  // A redelivered event still carries the original discount amounts, and
  // Stripe's idempotency keys expire: the paid invoice itself records its
  // true-up (read fresh, not from the event), so it is billed once.
  const current = await stripe().invoices.retrieve(invoice.id);
  if (current.metadata?.[TRUE_UP_METADATA_KEY]) return 0;

  // A one-off invoice is not tied to the subscription: give it the
  // subscription's card, else Stripe falls back to the customer default.
  const subscription = await stripe().subscriptions.retrieve(subscriptionId);
  const paymentMethod =
    typeof subscription.default_payment_method === "string"
      ? subscription.default_payment_method
      : subscription.default_payment_method?.id;

  const description = `Founding-50 discount beyond the ${FOUNDING_OFFER.months}-month window (invoice ${invoice.id})`;
  const trueUp = await stripe().invoices.create(
    {
      customer: customerId,
      collection_method: "charge_automatically",
      auto_advance: true,
      pending_invoice_items_behavior: "exclude",
      description,
      metadata: { [FOUNDING_METADATA_KEY]: invoice.id },
      ...(paymentMethod && { default_payment_method: paymentMethod }),
    },
    { idempotencyKey: `founding-true-up-${invoice.id}` },
  );
  await stripe().invoiceItems.create(
    {
      customer: customerId,
      invoice: trueUp.id,
      amount,
      currency: invoice.currency,
      description,
    },
    { idempotencyKey: `founding-true-up-item-${invoice.id}` },
  );
  // Marked before finalizing: a crash after this leaves a draft that
  // `auto_advance` finalizes, never a second true-up.
  await stripe().invoices.update(invoice.id, {
    metadata: { [TRUE_UP_METADATA_KEY]: trueUp.id },
  });
  await stripe().invoices.finalizeInvoice(trueUp.id, undefined, {
    idempotencyKey: `founding-true-up-finalize-${invoice.id}`,
  });
  try {
    await stripe().subscriptions.deleteDiscount(subscriptionId);
  } catch (e) {
    logger.warn(`[stripe] founding coupon of ${subscriptionId} not removed`, e);
  }
  logger.info(
    `[stripe] founding true-up of ${amount} ${invoice.currency} for invoice ${invoice.id}`,
  );
  return amount;
};

/**
 * The discount on each line's time after `seatEndsAt`, for lines whose
 * period ends past the window (plus margin). A founding subscription
 * carries no other discount (the coupon replaces a typed code).
 */
const overDiscount = (lines: Stripe.InvoiceLineItem[], seatEndsAt: number) => {
  let total = 0;
  for (const line of lines) {
    const start = line.period.start * 1000;
    const end = line.period.end * 1000;
    if (end <= seatEndsAt + FOUNDING_END_MARGIN_MS || end <= start) continue;
    const discounted = (line.discount_amounts ?? []).reduce(
      (sum, d) => sum + d.amount,
      0,
    );
    const share = (end - Math.max(start, seatEndsAt)) / (end - start);
    total += Math.round(discounted * Math.min(1, share));
  }
  return total;
};
