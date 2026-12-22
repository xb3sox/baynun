import { and, eq, gt, inArray, isNull, notInArray, or } from "@workspace/db";
import { customer, paymentAttempt, subscription } from "@workspace/db/schema";

import { BillingProvider } from "../types";
import { stripe } from "./sdk";

import type { BillingTx } from "../types";
import type { Stripe } from "stripe";

/**
 * Stripe reports a subscription `active` after its payment was refunded, so
 * whether a refund ended the paid period is worked out here (#980), always
 * from what Stripe holds now and never from the order events came in.
 *
 * The result is stored as a link: the `payment_attempt` rows (one per
 * refunded invoice) that ended the period carry the row's `subscriptionId`,
 * which `resolveBillingStatus` reads as `refunded`.
 */

type Reader = Pick<BillingTx, "select">;

const toDate = (seconds: number) => new Date(seconds * 1000);

/** Money returned on an invoice: succeeded refunds of all its payments. */
export const sumRefunds = async (invoiceId: string) => {
  let total = 0;
  let refundedAt = 0;
  for await (const { payment } of stripe().invoicePayments.list({
    invoice: invoiceId,
    status: "paid",
    limit: 100,
  })) {
    const intent = payment.payment_intent;
    if (!intent) continue;
    for await (const refund of stripe().refunds.list({
      payment_intent: typeof intent === "string" ? intent : intent.id,
      limit: 100,
    })) {
      if (refund.status !== "succeeded") continue;
      total += refund.amount;
      refundedAt = Math.max(refundedAt, refund.created);
    }
  }
  return { total, refundedAt };
};

/** The periods an invoice's lines bill (it embeds only the first lines). */
const periodsOf = async (invoice: Stripe.Invoice) => {
  if (!invoice.lines.has_more) return invoice.lines.data.map((l) => l.period);
  const periods: Stripe.InvoiceLineItem["period"][] = [];
  for await (const line of stripe().invoices.listLineItems(invoice.id, {
    limit: 100,
  })) {
    periods.push(line.period);
  }
  return periods;
};

/**
 * The refund that ended the subscription's paid period, or null while the
 * period is paid for. Counted are the paid invoices of the current period,
 * or, while none of it is paid (a renewal's draft), of the last paid one.
 * The period is refunded when the first invoice that charged for it, usually
 * the plan's own, is fully refunded, and so is everything paid after that
 * refund: a payment made later (a plan change) buys the period back, one
 * made earlier does not.
 */
export const findEndingRefund = async (
  subscriptionId: string,
  currentStartsAt: Date,
) => {
  // Newest first; a period has far fewer invoices than one page.
  const { data } = await stripe().invoices.list({
    subscription: subscriptionId,
    status: "paid",
    limit: 100,
  });
  const paid = await Promise.all(
    data.map(async (invoice) => {
      const periods = await periodsOf(invoice);
      return {
        invoice,
        periods,
        endsAt: Math.max(...periods.map(({ end }) => end)),
      };
    }),
  );
  const current = paid.filter(({ periods }) =>
    periods.some(({ start }) => toDate(start) >= currentStartsAt),
  );
  const covering = current.length
    ? current
    : paid.filter(({ endsAt }) => endsAt === paid[0]?.endsAt);

  const charged = covering.filter(({ invoice }) => invoice.total > 0);
  const first = covering.at(-1);
  const main = charged.at(-1);
  // Nothing charged (a trial, a full coupon), or the plan was paid from the
  // customer's credit: no refund can end it.
  if (!first || !main || main.invoice.amount_paid <= 0) return null;
  const { total, refundedAt } = await sumRefunds(main.invoice.id);
  if (total < main.invoice.amount_paid) return null;

  const invoiceIds = [main.invoice.id];
  let endedAt = refundedAt;
  for (const { invoice } of charged.slice(0, -1)) {
    const paidAt = invoice.status_transitions.paid_at ?? 0;
    if (invoice.amount_paid <= 0 || paidAt <= refundedAt) continue;
    const later = await sumRefunds(invoice.id);
    if (later.total < invoice.amount_paid) return null;
    invoiceIds.push(invoice.id);
    endedAt = Math.max(endedAt, later.refundedAt);
  }

  // The first invoice's: a plan change bills only the rest of the period.
  const start =
    first.periods.find(({ end }) => end === first.endsAt)?.start ?? endedAt;
  return {
    invoiceIds,
    periodStartsAt: toDate(start),
    periodEndsAt: toDate(Math.max(start, Math.min(endedAt, main.endsAt))),
  };
};

/** Serializes a customer's subscription writes until commit. */
export const lockCustomer = (tx: BillingTx, customerId: string) =>
  tx
    .select({ id: customer.id })
    .from(customer)
    .where(eq(customer.id, customerId))
    .for("no key update");

/** The subscription's stored row; its `updatedAt` tells concurrent writes. */
export const findStoredRow = async (reader: Reader, externalId: string) => {
  const [row] = await reader
    .select()
    .from(subscription)
    .where(
      and(
        eq(subscription.store, BillingProvider.STRIPE),
        eq(subscription.externalId, externalId),
      ),
    );
  return row;
};

/** Whether any Stripe payment of this workspace or user was refunded. */
export const hasRefunds = async (reader: Reader, referenceId: string) => {
  const rows = await reader
    .select({ id: paymentAttempt.id })
    .from(paymentAttempt)
    .where(
      and(
        eq(paymentAttempt.provider, BillingProvider.STRIPE),
        eq(paymentAttempt.referenceId, referenceId),
        gt(paymentAttempt.refundedAmount, 0),
      ),
    )
    .limit(1);
  return rows.length > 0;
};

/** Whether `linkEndingRefunds` would change nothing. */
export const hasSameLinks = async (
  reader: Reader,
  subscriptionId: string,
  invoiceIds: string[],
) => {
  const rows = await reader
    .select({ id: paymentAttempt.id })
    .from(paymentAttempt)
    .where(
      and(
        eq(paymentAttempt.provider, BillingProvider.STRIPE),
        or(
          and(
            eq(paymentAttempt.subscriptionId, subscriptionId),
            notInArray(paymentAttempt.providerInvoiceId, invoiceIds),
          ),
          and(
            isNull(paymentAttempt.subscriptionId),
            inArray(paymentAttempt.providerInvoiceId, invoiceIds),
          ),
        ),
      ),
    )
    .limit(1);
  return rows.length === 0;
};

/** Links the refunded invoices that ended the period; none clears it. */
export const linkEndingRefunds = async (
  tx: BillingTx,
  subscriptionId: string,
  invoiceIds: string[],
) => {
  await tx
    .update(paymentAttempt)
    .set({ subscriptionId: null })
    .where(
      and(
        eq(paymentAttempt.provider, BillingProvider.STRIPE),
        eq(paymentAttempt.subscriptionId, subscriptionId),
        notInArray(paymentAttempt.providerInvoiceId, invoiceIds),
      ),
    );
  if (!invoiceIds.length) return;
  await tx
    .update(paymentAttempt)
    .set({ subscriptionId })
    .where(
      and(
        eq(paymentAttempt.provider, BillingProvider.STRIPE),
        inArray(paymentAttempt.providerInvoiceId, invoiceIds),
        isNull(paymentAttempt.subscriptionId),
      ),
    );
};

/** Whether a refund ended this subscription row's paid period. */
export const isEndedByRefund = async (
  reader: Reader,
  subscriptionId: string,
) => {
  const rows = await reader
    .select({ id: paymentAttempt.id })
    .from(paymentAttempt)
    .where(
      and(
        eq(paymentAttempt.provider, BillingProvider.STRIPE),
        eq(paymentAttempt.subscriptionId, subscriptionId),
        eq(paymentAttempt.status, "refunded"),
      ),
    )
    .limit(1);
  return rows.length > 0;
};
