import { findVariantById } from "@workspace/billing";
import { getCustomerByExternalId } from "@workspace/billing/server";
import { and, eq, gte } from "@workspace/db";
import {
  paymentAttempt,
  paymentEvent,
  subscription,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { BillingProvider } from "../types";
import { isEndedByRefund, lockCustomer } from "./refund-state";
import { stripe } from "./sdk";
import { subscriptionStatusChangeHandler } from "./subscription";

import type { BillingTx, PaymentEventCallback } from "../types";
import type { Stripe } from "stripe";

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : value?.id;

const subscriptionIdOf = (invoice: Stripe.Invoice) =>
  idOf(invoice.parent?.subscription_details?.subscription);

/**
 * The subscription invoice a payment intent paid. Since API 2025-03-31
 * charges and payment intents no longer name their invoice: the link is the
 * invoice payment.
 */
const findInvoice = async (paymentIntentId: string) => {
  const { data } = await stripe().invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: paymentIntentId },
    status: "paid",
    limit: 1,
  });
  const invoiceId = idOf(data[0]?.invoice);
  return invoiceId ? stripe().invoices.retrieve(invoiceId) : null;
};

/**
 * Money returned on an invoice so far: the succeeded refunds of every payment
 * of it. A pending refund counts once it succeeds (`refund.updated`).
 */
const sumRefunds = async (invoiceId: string) => {
  let total = 0;
  let refundedAt = 0;
  for await (const { payment } of stripe().invoicePayments.list({
    invoice: invoiceId,
    status: "paid",
  })) {
    const paymentIntent = idOf(payment.payment_intent);
    if (!paymentIntent) continue;
    for await (const refund of stripe().refunds.list({
      payment_intent: paymentIntent,
      limit: 100,
    })) {
      if (refund.status !== "succeeded") continue;
      total += refund.amount;
      refundedAt = Math.max(refundedAt, refund.created);
    }
  }
  return { total, refundedAt: new Date(refundedAt * 1000) };
};

/** When the periods an invoice bills start (ms); prorations start mid-period. */
const periodStarts = async (invoiceId: string) => {
  const starts = new Set<number>();
  for await (const line of stripe().invoices.listLineItems(invoiceId, {
    limit: 100,
  })) {
    starts.add(line.period.start * 1000);
  }
  return starts;
};

/** A refund already ended the period since `startsAt`; a later payment resumed it. */
const wasEndedSince = async (
  tx: BillingTx,
  referenceId: string,
  startsAt: Date,
) => {
  const rows = await tx
    .select({ id: paymentEvent.id })
    .from(paymentEvent)
    .innerJoin(paymentAttempt, eq(paymentAttempt.id, paymentEvent.attemptId))
    .where(
      and(
        eq(paymentAttempt.provider, BillingProvider.STRIPE),
        eq(paymentAttempt.referenceId, referenceId),
        eq(paymentEvent.periodEffect, "ended"),
        gte(paymentAttempt.paidAt, startsAt),
      ),
    )
    .limit(1);
  return rows.length > 0;
};

/**
 * A refund was created or changed in Stripe (#980). The event only names the
 * payment: amounts, statuses and periods are read from Stripe, so repeated
 * and out-of-order events give the same result. Each new refunded total of an
 * invoice is one `payment_event` row and one audit row, in one transaction,
 * as for Moyasar. Refunding all that was paid for the running period ends it
 * now; a partial refund, or one of an older invoice or of a mid-period plan
 * change, is only recorded. The Stripe subscription is not touched: it renews
 * unless it is cancelled there.
 */
export const refundStatusChangeHandler = async (
  refund: Stripe.Refund,
  onPaymentEvent?: PaymentEventCallback,
) => {
  const paymentId = idOf(refund.payment_intent);
  const invoice = paymentId ? await findInvoice(paymentId) : null;
  const externalId = invoice ? subscriptionIdOf(invoice) : undefined;
  const customerId = idOf(invoice?.customer);
  const payer = customerId ? await getCustomerByExternalId(customerId) : null;
  if (!paymentId || !invoice?.id || !externalId || !customerId || !payer) {
    logger.warn(
      `[stripe] refund ${refund.id} is not of a workspace's subscription payment, ignoring`,
    );
    return;
  }
  const invoiceId = invoice.id;
  const { total, refundedAt } = await sumRefunds(invoiceId);
  if (total <= 0) return;
  const starts = await periodStarts(invoiceId);

  // The row may be missing or a period behind: this event can come first.
  await subscriptionStatusChangeHandler({ id: externalId, customerId });

  await db.transaction(async (tx) => {
    await lockCustomer(tx, payer.id);
    const [period] = await tx
      .select()
      .from(subscription)
      .where(
        and(
          eq(subscription.externalId, externalId),
          eq(subscription.store, BillingProvider.STRIPE),
        ),
      );
    if (!period) throw new Error(`subscription ${externalId} not synced`);

    const [known] = await tx
      .select()
      .from(paymentAttempt)
      .where(
        and(
          eq(paymentAttempt.provider, BillingProvider.STRIPE),
          eq(paymentAttempt.providerInvoiceId, invoiceId),
        ),
      );
    // Totals only grow: a refund that fails after it succeeded is paid back
    // another way (Stripe's advice), so it does not reopen the period.
    const refundedBefore = known?.refundedAmount ?? 0;
    if (total <= refundedBefore) return;

    const isFull = total >= invoice.amount_paid;
    const isEnding =
      isFull &&
      (starts.has(period.periodStartsAt.getTime()) ||
        (await wasEndedSince(tx, payer.referenceId, period.periodStartsAt)));
    const state = {
      status: isFull ? ("refunded" as const) : ("partially_refunded" as const),
      refundedAmount: total,
      subscriptionId: isEnding ? period.id : null,
    };
    const variant = findVariantById(period.variantId);
    const [attempt] = known
      ? await tx
          .update(paymentAttempt)
          .set(state)
          .where(eq(paymentAttempt.id, known.id))
          .returning()
      : await tx
          .insert(paymentAttempt)
          .values({
            ...state,
            provider: BillingProvider.STRIPE,
            referenceId: payer.referenceId,
            variantId: period.variantId,
            amount: invoice.amount_paid,
            currency: invoice.currency.toUpperCase(),
            interval:
              variant && "interval" in variant ? variant.interval : null,
            providerInvoiceId: invoiceId,
            providerPaymentId: paymentId,
            paidAt: new Date((invoice.status_transitions.paid_at ?? 0) * 1000),
          })
          .returning();
    if (!attempt) throw new Error("payment attempt write failed");

    if (isEnding) {
      const now = new Date();
      await tx
        .update(subscription)
        .set({
          status: "canceled",
          periodEndsAt: period.periodEndsAt < now ? period.periodEndsAt : now,
        })
        .where(eq(subscription.id, period.id));
    }

    const [row] = await tx
      .insert(paymentEvent)
      .values({
        provider: BillingProvider.STRIPE,
        referenceId: payer.referenceId,
        attemptId: attempt.id,
        providerPaymentId: paymentId,
        type: "refunded",
        amount: total - refundedBefore,
        refundedTotal: total,
        currency: attempt.currency,
        periodEffect: isEnding ? "ended" : "none",
        occurredAt: refundedAt,
      })
      .returning();
    if (!row) throw new Error("payment event write failed");
    await onPaymentEvent?.(
      {
        type: "payment.refunded",
        provider: BillingProvider.STRIPE,
        eventId: row.id,
        referenceId: payer.referenceId,
        attemptId: attempt.id,
        paymentId,
        variantId: attempt.variantId,
        amount: row.amount,
        currency: row.currency,
        refundedTotal: total,
        periodEffect: isEnding ? "ended" : "none",
        occurredAt: refundedAt.toISOString(),
        source: "webhook",
      },
      tx,
    );
    logger.info(
      `[stripe] invoice ${invoiceId} refunded ${total}/${invoice.amount_paid}${isEnding ? `; period of ${externalId} ended` : ""}`,
    );
  });
};

/**
 * A paid invoice of a refunded subscription may bring its plan back. Stripe
 * sends no subscription event when a renewal's draft invoice is paid (the
 * status was `active` already), so the payment itself triggers the sync.
 */
export const resumeRefundedSubscription = async (invoice: Stripe.Invoice) => {
  const id = subscriptionIdOf(invoice);
  const customerId = idOf(invoice.customer);
  if (!id || !customerId || !(await isEndedByRefund(db, id))) return;
  await subscriptionStatusChangeHandler({ id, customerId });
};
