import { findVariantById } from "@workspace/billing";
import { getCustomerByExternalId } from "@workspace/billing/server";
import { and, eq } from "@workspace/db";
import { paymentAttempt, paymentEvent } from "@workspace/db/schema";
import { logger } from "@workspace/shared/logger";

import { planOfVariant } from "../moyasar/founding";
import { BillingProvider } from "../types";
import { FOUNDING_METADATA_KEY } from "./founding";
import { sumRefunds } from "./refund-state";
import { stripe } from "./sdk";
import { subscriptionStatusChangeHandler } from "./subscription";

import type { BillingTx, PaymentEventCallback } from "../types";
import type { SyncedPeriod } from "./subscription";
import type { Stripe } from "stripe";

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : value?.id;

/** The subscription an invoice bills, if its customer is one of ours. */
const findPayer = async (invoice: Stripe.Invoice) => {
  const id = idOf(invoice.parent?.subscription_details?.subscription);
  const customerId = idOf(invoice.customer);
  if (!id || !customerId) return null;
  const customer = await getCustomerByExternalId(customerId);
  return customer
    ? { id, customerId, referenceId: customer.referenceId }
    : null;
};

/**
 * The invoice a payment intent paid. Since API 2025-03-31 charges and
 * payment intents no longer name their invoice: the link is the invoice
 * payment.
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

const findAttempt = async (tx: BillingTx, invoiceId: string) => {
  const [attempt] = await tx
    .select()
    .from(paymentAttempt)
    .where(
      and(
        eq(paymentAttempt.provider, BillingProvider.STRIPE),
        eq(paymentAttempt.providerInvoiceId, invoiceId),
      ),
    );
  return attempt;
};

/**
 * Whether an invoice was paid at the Founding-50 price of `variantId`'s plan
 * (#1081). Read from the invoice, as a full refund frees the seat (#984); its
 * metadata outlives the coupon, so the discount itself must be there too.
 */
const isFoundingInvoice = (invoice: Stripe.Invoice, variantId: string) => {
  const bought =
    invoice.parent?.subscription_details?.metadata?.[FOUNDING_METADATA_KEY];
  return (
    !!bought &&
    planOfVariant(bought) === planOfVariant(variantId) &&
    !!invoice.total_discount_amounts?.some(({ amount }) => amount > 0)
  );
};

/**
 * Brings an invoice's `payment_attempt` to its refunded total. A higher
 * total is new money returned: one ledger row and one audit row. A lower one
 * is a refund that was cancelled or failed after it succeeded.
 */
const recordRefund = async (
  tx: BillingTx,
  {
    invoice,
    paymentId,
    referenceId,
    total,
    refundedAt,
    period,
    onPaymentEvent,
  }: {
    invoice: Stripe.Invoice;
    paymentId: string;
    referenceId: string;
    total: number;
    refundedAt: Date;
    period: SyncedPeriod;
    onPaymentEvent?: PaymentEventCallback;
  },
) => {
  const provider = BillingProvider.STRIPE;
  const known = await findAttempt(tx, invoice.id);
  const before = known?.refundedAmount ?? 0;
  if (total === before) return;

  const state = {
    status:
      total >= invoice.amount_paid
        ? ("refunded" as const)
        : total > 0
          ? ("partially_refunded" as const)
          : ("paid" as const),
    refundedAmount: total,
    founding: isFoundingInvoice(invoice, period.variantId),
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
          provider,
          referenceId,
          variantId: period.variantId,
          amount: invoice.amount_paid,
          currency: invoice.currency.toUpperCase(),
          interval: variant && "interval" in variant ? variant.interval : null,
          providerInvoiceId: invoice.id,
          providerPaymentId: paymentId,
          paidAt: new Date((invoice.status_transitions.paid_at ?? 0) * 1000),
        })
        .returning();
  if (!attempt) throw new Error("payment attempt write failed");
  if (total < before) {
    logger.warn(
      `[stripe] refund on invoice ${invoice.id} taken back: ${before} -> ${total}`,
    );
    return;
  }

  const periodEffect = period.endedByInvoiceIds.includes(invoice.id)
    ? ("ended" as const)
    : ("none" as const);
  const key = {
    provider,
    providerPaymentId: paymentId,
    type: "refunded" as const,
    refundedTotal: total,
  };
  const [inserted] = await tx
    .insert(paymentEvent)
    .values({
      ...key,
      referenceId,
      attemptId: attempt.id,
      amount: total - before,
      currency: attempt.currency,
      periodEffect,
      occurredAt: refundedAt,
    })
    .onConflictDoNothing()
    .returning({ id: paymentEvent.id });
  // The ledger keeps one row when a refund fails and is made again (same total).
  const [event] = inserted
    ? [inserted]
    : await tx
        .select({ id: paymentEvent.id })
        .from(paymentEvent)
        .where(
          and(
            eq(paymentEvent.provider, key.provider),
            eq(paymentEvent.providerPaymentId, key.providerPaymentId),
            eq(paymentEvent.type, key.type),
            eq(paymentEvent.refundedTotal, key.refundedTotal),
          ),
        );
  if (!event) throw new Error("payment event write failed");

  await onPaymentEvent?.(
    {
      type: "payment.refunded",
      provider,
      eventId: event.id,
      referenceId,
      attemptId: attempt.id,
      paymentId,
      variantId: attempt.variantId,
      amount: total - before,
      currency: attempt.currency,
      refundedTotal: total,
      periodEffect,
      occurredAt: refundedAt.toISOString(),
      source: "webhook",
    },
    tx,
  );
};

/**
 * A refund was created, changed or failed in Stripe (#980). The event only
 * names the payment: the refunded total and what it means for the plan are
 * read from Stripe (`findEndingRefund`), so repeated and out-of-order events
 * give the same result. The Stripe subscription is not touched: it renews
 * unless it is cancelled there.
 */
export const refundStatusChangeHandler = async (
  refund: Stripe.Refund,
  onPaymentEvent?: PaymentEventCallback,
) => {
  const paymentId = idOf(refund.payment_intent);
  const invoice = paymentId ? await findInvoice(paymentId) : null;
  const payer = invoice ? await findPayer(invoice) : null;
  if (!paymentId || !invoice || !payer) {
    logger.warn(
      `[stripe] refund ${refund.id} is not of a workspace's subscription payment, ignoring`,
    );
    return;
  }
  await subscriptionStatusChangeHandler({
    id: payer.id,
    customerId: payer.customerId,
    readRefund: async () => {
      const { total, refundedAt } = await sumRefunds(invoice.id);
      return {
        isRecorded: async (tx) =>
          ((await findAttempt(tx, invoice.id))?.refundedAmount ?? 0) === total,
        write: (tx, period) =>
          recordRefund(tx, {
            invoice,
            paymentId,
            referenceId: payer.referenceId,
            total,
            refundedAt: new Date(refundedAt * 1000),
            period,
            onPaymentEvent,
          }),
      };
    },
  });
};

/**
 * A paid invoice may bring a refunded plan back. Stripe sends no
 * subscription event when a renewal's draft invoice is paid (the status was
 * `active` already), so the payment itself triggers the sync.
 */
export const invoicePaidHandler = async (invoice: Stripe.Invoice) => {
  const payer = await findPayer(invoice);
  if (payer) await subscriptionStatusChangeHandler(payer);
};
