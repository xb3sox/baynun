import { and, desc, eq } from "@workspace/db";
import {
  customer,
  paymentAttempt,
  paymentEvent,
  subscription,
} from "@workspace/db/schema";
import { logger } from "@workspace/shared/logger";

import { BillingProvider } from "../types";

import type { BillingTx } from "../types";
import type { Stripe } from "stripe";

/**
 * A Stripe subscription is one row for all its periods, and Stripe reports it
 * `active` after its payment was refunded (#980). So the refund that ended the
 * running period is marked: its `payment_attempt` (one per refunded invoice)
 * links the row by `subscriptionId`, which is also what `resolveBillingStatus`
 * reads as `refunded`. The link is dropped when the subscription is paid
 * again. A refund that ended nothing (partial, an older period) has no link.
 */

/** Serializes a customer's subscription syncs and refunds until commit. */
export const lockCustomer = (tx: BillingTx, customerId: string) =>
  tx
    .select({ id: customer.id })
    .from(customer)
    .where(eq(customer.id, customerId))
    .for("no key update");

const endingRefunds = (tx: Pick<BillingTx, "select">, externalId: string) =>
  tx
    .select({
      subscriptionId: subscription.id,
      refundedAt: paymentEvent.occurredAt,
    })
    .from(subscription)
    .innerJoin(
      paymentAttempt,
      eq(paymentAttempt.subscriptionId, subscription.id),
    )
    .innerJoin(paymentEvent, eq(paymentEvent.attemptId, paymentAttempt.id))
    .where(
      and(
        eq(subscription.store, BillingProvider.STRIPE),
        eq(subscription.externalId, externalId),
        eq(paymentEvent.periodEffect, "ended"),
      ),
    )
    .orderBy(desc(paymentEvent.occurredAt))
    .limit(1);

/** Whether a refund ended this Stripe subscription's running period. */
export const isEndedByRefund = async (
  tx: Pick<BillingTx, "select">,
  externalId: string,
) => (await endingRefunds(tx, externalId)).length > 0;

/**
 * Whether a refunded subscription stays ended for the state Stripe reports
 * now. Only a payment after the refund brings it back: its latest invoice,
 * paid later, with money or for a new period (a coupon or credit can cover a
 * renewal in full; a zero-amount plan change does not re-pay the refunded
 * period). Until then a renewal's draft or failed invoice restores nothing.
 */
export const staysRefunded = async (
  tx: BillingTx,
  live: Stripe.Subscription,
  periodStartsAt: Date,
) => {
  const [ended] = await endingRefunds(tx, live.id);
  if (!ended) return false;

  const invoice =
    typeof live.latest_invoice === "object" ? live.latest_invoice : null;
  const paidAt = (invoice?.status_transitions.paid_at ?? 0) * 1000;
  const isPaidAgain =
    invoice?.status === "paid" &&
    paidAt > ended.refundedAt.getTime() &&
    (invoice.amount_paid > 0 || periodStartsAt > ended.refundedAt);
  if (!isPaidAgain) return true;

  await tx
    .update(paymentAttempt)
    .set({ subscriptionId: null })
    .where(eq(paymentAttempt.subscriptionId, ended.subscriptionId));
  logger.info(`[stripe] subscription ${live.id} paid again after its refund`);
  return false;
};
