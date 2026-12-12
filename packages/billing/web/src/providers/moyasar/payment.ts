import { FOUNDING_OFFER } from "@workspace/billing";
import {
  aliasedTable,
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
} from "@workspace/db";
import {
  customer,
  order,
  paymentAttempt,
  paymentEvent,
  subscription,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { BillingProvider } from "../types";
import {
  cancelInvoice,
  fetchInvoice,
  fetchPayment,
  MoyasarNotFoundError,
} from "./api";
import { releaseRefundedFoundingSeat, startFoundingSeat } from "./founding";
import {
  classifyPayment,
  ledgerEventsFor,
  otherPaymentReason,
  transition,
} from "./lifecycle";

import type {
  BillingPaymentEvent,
  BillingTx,
  PaymentEventCallback,
  PaymentEventSource,
} from "../types";
import type { MoyasarInvoice, MoyasarPayment } from "./api";
import type { LedgerEvent, PeriodEffect, Transition } from "./lifecycle";
import type {
  SelectPaymentAttempt,
  SelectPaymentEvent,
} from "@workspace/db/schema";

type Tx = BillingTx;

/** Calendar months, clamped: Jan 31 + 1 month = Feb 28/29, not Mar 3. */
const addMonths = (start: Date, months: number) => {
  const end = new Date(start);
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0),
  ).getUTCDate();
  end.setUTCDate(Math.min(start.getUTCDate(), lastDay));
  return end;
};

export const addInterval = (start: Date, interval: string) => {
  const end = new Date(start);
  switch (interval) {
    case "day":
      end.setUTCDate(end.getUTCDate() + 1);
      break;
    case "week":
      end.setUTCDate(end.getUTCDate() + 7);
      break;
    case "month":
      return addMonths(start, 1);
    case "year":
      return addMonths(start, 12);
    default:
      throw new Error(`Unsupported interval: ${interval}`);
  }
  return end;
};

/**
 * Server-side checks of Moyasar's own records against the pending attempt.
 * The invoice id stored at checkout is what binds the payment to a tenant;
 * metadata is a second check and must never point at another attempt.
 */
const findMismatch = (
  attempt: SelectPaymentAttempt,
  payment: MoyasarPayment,
  invoice: MoyasarInvoice,
): string | null => {
  if (payment.amount !== attempt.amount || invoice.amount !== attempt.amount) {
    return "amount";
  }
  if (
    payment.currency?.toUpperCase() !== attempt.currency ||
    invoice.currency?.toUpperCase() !== attempt.currency
  ) {
    return "currency";
  }
  for (const metadata of [invoice.metadata, payment.metadata]) {
    if (!metadata) continue;
    if (
      (metadata.attemptId !== undefined && metadata.attemptId !== attempt.id) ||
      (metadata.referenceId !== undefined &&
        metadata.referenceId !== attempt.referenceId) ||
      (metadata.variantId !== undefined &&
        metadata.variantId !== attempt.variantId)
    ) {
      return "metadata";
    }
  }
  return null;
};

const getOrCreateCustomer = async (tx: Tx, referenceId: string) => {
  await tx
    .insert(customer)
    .values({
      referenceId,
      // Moyasar has no customer object; the tenant id is the stable key.
      externalId: referenceId,
      provider: BillingProvider.MOYASAR,
    })
    .onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(customer)
    .where(
      and(
        eq(customer.referenceId, referenceId),
        eq(customer.provider, BillingProvider.MOYASAR),
      ),
    );
  if (!row) throw new Error("customer upsert failed");
  return row;
};

const laterPeriod = aliasedTable(subscription, "later_period");

/** Grants the purchased period. Runs once, inside the attempt's row lock. */
const activate = async (
  tx: Tx,
  attempt: SelectPaymentAttempt,
  paymentId: string,
  paidAt: Date,
) => {
  const { id: customerId } = await getOrCreateCustomer(tx, attempt.referenceId);

  if (!attempt.interval) {
    const [row] = await tx
      .insert(order)
      .values({
        customerId,
        externalId: paymentId,
        variantId: attempt.variantId,
        status: "succeeded",
        store: BillingProvider.MOYASAR,
      })
      .returning({ id: order.id });
    return { orderId: row?.id ?? null, subscriptionId: null };
  }

  // One subscription-like row per paid period. A renewal paid before the
  // period it renews ends starts where that one ends; paid later (the
  // period lapsed or was ended by a refund), it starts now.
  let startsAt = paidAt;
  if (attempt.renewsSubscriptionId) {
    const [renewed] = await tx
      .select({
        status: subscription.status,
        periodEndsAt: subscription.periodEndsAt,
      })
      .from(subscription)
      .where(eq(subscription.id, attempt.renewsSubscriptionId));
    if (renewed) {
      // A later period (an upgrade or a new purchase) already replaced the
      // renewed one: granting would stack an overlapping, double-paid period.
      const [newer] = await tx
        .select({ id: laterPeriod.id })
        .from(laterPeriod)
        .where(
          and(
            eq(laterPeriod.customerId, customerId),
            eq(laterPeriod.store, BillingProvider.MOYASAR),
            inArray(laterPeriod.status, ["active", "trialing", "past_due"]),
            gt(laterPeriod.periodEndsAt, renewed.periodEndsAt),
          ),
        )
        .limit(1);
      if (newer) {
        logger.error(
          `[moyasar] renewal ${attempt.id} paid by ${paymentId} after period ${newer.id} replaced it; no period granted, refund it in the Moyasar dashboard`,
        );
        return { orderId: null, subscriptionId: null };
      }
    }
    if (renewed?.status === "active" && renewed.periodEndsAt > paidAt) {
      startsAt = renewed.periodEndsAt;
    }
    if (renewed?.status === "past_due") {
      // Paid up: the lapsed period is just ended, not owed any more.
      await tx
        .update(subscription)
        .set({ status: "active" })
        .where(eq(subscription.id, attempt.renewsSubscriptionId));
    }
  }

  // A paid founding checkout starts the workspace's Founding-50 window.
  if (!attempt.renewsSubscriptionId) {
    await startFoundingSeat(
      tx,
      attempt,
      startsAt,
      addMonths(startsAt, FOUNDING_OFFER.months),
    );
  }

  const [row] = await tx
    .insert(subscription)
    .values({
      customerId,
      externalId: attempt.id,
      variantId: attempt.variantId,
      status: "active",
      store: BillingProvider.MOYASAR,
      periodStartsAt: startsAt,
      periodEndsAt: addInterval(startsAt, attempt.interval),
    })
    .returning({ id: subscription.id });
  return { orderId: null, subscriptionId: row?.id ?? null };
};

/**
 * A renewal payment failed after the period it renews ended: that period is
 * `past_due`. Inside the period nothing changes yet (the invoice can still
 * be paid); the renewal pass marks it once the period ends.
 */
const markRenewedPastDue = async (
  tx: Tx,
  attempt: SelectPaymentAttempt,
  at: Date,
) => {
  if (!attempt.renewsSubscriptionId) return;
  await tx
    .update(subscription)
    .set({ status: "past_due" })
    .where(
      and(
        eq(subscription.id, attempt.renewsSubscriptionId),
        eq(subscription.status, "active"),
        lte(subscription.periodEndsAt, at),
      ),
    );
};

/**
 * Ends the period this attempt paid for, now: the subscription row becomes
 * `canceled` with its end moved to `at` (entitlements read it on the next
 * request and fall back to free limits); a one-time order becomes `refunded`.
 * Nothing else is deleted.
 */
const endPeriod = async (tx: Tx, attempt: SelectPaymentAttempt, at: Date) => {
  if (attempt.subscriptionId) {
    const [row] = await tx
      .select({
        periodStartsAt: subscription.periodStartsAt,
        periodEndsAt: subscription.periodEndsAt,
      })
      .from(subscription)
      .where(eq(subscription.id, attempt.subscriptionId));
    if (row) {
      // A renewal refunded before it starts ends at its own start, never
      // before it (an empty period, not a negative one).
      const endsAt = row.periodEndsAt < at ? row.periodEndsAt : at;
      await tx
        .update(subscription)
        .set({
          status: "canceled",
          periodEndsAt:
            endsAt < row.periodStartsAt ? row.periodStartsAt : endsAt,
        })
        .where(eq(subscription.id, attempt.subscriptionId));
    }
  }
  if (attempt.orderId) {
    await tx
      .update(order)
      .set({ status: "refunded" })
      .where(eq(order.id, attempt.orderId));
  }
};

const isLockNotAvailable = (error: unknown): boolean => {
  for (
    let e = error;
    e && typeof e === "object";
    e = (e as { cause?: unknown }).cause
  ) {
    if ((e as { code?: unknown }).code === "55P03") return true;
  }
  return false;
};

/** Thrown (as HTTP 409) when another delivery holds the attempt. */
export const isAttemptBusy = (error: unknown) =>
  error instanceof HttpException && error.status === HttpStatusCode.CONFLICT;

/**
 * Locks one attempt row without waiting. A concurrent holder (webhook or
 * reconciliation) makes this answer 409 at once instead of parking a pooled
 * connection behind the holder's provider calls; Moyasar retries a webhook,
 * the job retries on its next pass.
 */
export const lockAttempt = async (tx: Tx, attemptId: string) => {
  const [attempt] = await tx
    .select()
    .from(paymentAttempt)
    .where(eq(paymentAttempt.id, attemptId))
    .for("update", { noWait: true })
    .catch((error: unknown) => {
      if (isLockNotAvailable(error)) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "billing:error.webhook.unhandledEvent",
        });
      }
      throw error;
    });
  return attempt ?? null;
};

/** Content checks that ran after the identity check passed. */
const CONTENT_REJECTIONS = new Set(["amount", "currency", "metadata"]);

/**
 * Payments whose OWN final outcome was verified for this attempt, so they
 * need no re-fetch. Every ledger row we write, and whether it qualifies:
 *
 * | type      | reason                         | skip? | why                                         |
 * | --------- | ------------------------------ | ----- | ------------------------------------------- |
 * | failed    | null                           | yes   | the payment failed; Moyasar failures are final |
 * | voided    | null                           | yes   | voided is final                             |
 * | refunded  | null, refunded_total >= amount | yes   | fully refunded is final                     |
 * | refunded  | null, partial total            | no    | can still grow (and would have granted)     |
 * | confirmed | null                           | no    | a capture pays the attempt; never "settled" here |
 * | rejected  | amount / currency / metadata   | yes   | identity matched; the content is fixed      |
 * | rejected  | refund_amount                  | no    | an unusable total may be corrected later    |
 * | rejected  | payment / invoice              | no    | identity failed: the payment's own outcome  |
 * |           |                                |       | was never verified (stays in backoff)       |
 * | rejected  | other_payment / double_payment | no    | written only on a paid attempt, never here  |
 * | rejected  | invoice:<id> key (expiry path) | no    | not a payment id at all                     |
 */
export const settledPaymentIds = async (
  attempt: SelectPaymentAttempt,
  reader: Pick<typeof db, "select"> = db,
) => {
  const rows = await reader
    .select({
      id: paymentEvent.providerPaymentId,
      type: paymentEvent.type,
      reason: paymentEvent.reason,
      refundedTotal: paymentEvent.refundedTotal,
    })
    .from(paymentEvent)
    .where(eq(paymentEvent.attemptId, attempt.id));
  const settled = new Set<string>();
  for (const row of rows) {
    const final =
      (row.type === "failed" && row.reason === null) ||
      (row.type === "voided" && row.reason === null) ||
      (row.type === "refunded" &&
        row.reason === null &&
        row.refundedTotal >= attempt.amount) ||
      (row.type === "rejected" && CONTENT_REJECTIONS.has(row.reason ?? ""));
    if (final) settled.add(row.id);
  }
  return settled;
};

const fetchInvoiceOrEmpty = async (id: string): Promise<MoyasarInvoice> => {
  try {
    return await fetchInvoice(id);
  } catch (error) {
    if (!(error instanceof MoyasarNotFoundError)) throw error;
    return { id: "", status: "", amount: -1, currency: "" };
  }
};

/** The provider's own timestamp for an event, else the time we saw it. */
const providerTime = (...values: (string | null | undefined)[]) => {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return new Date();
};

const safeAmount = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : 0;

const occurredAt = (event: LedgerEvent, payment: MoyasarPayment) => {
  switch (event.type) {
    case "confirmed":
      return providerTime(payment.captured_at, payment.created_at);
    case "refunded":
      return providerTime(payment.refunded_at, payment.updated_at);
    case "voided":
      return providerTime(payment.voided_at, payment.updated_at);
    default:
      return providerTime(payment.updated_at, payment.created_at);
  }
};

const periodEffectOf = (
  event: LedgerEvent,
  effect: PeriodEffect,
): BillingPaymentEvent["periodEffect"] => {
  if (event.type === "confirmed" && effect === "grant") return "granted";
  if (
    (event.type === "refunded" || event.type === "voided") &&
    effect === "end"
  ) {
    return "ended";
  }
  return "none";
};

/**
 * Appends the payment's ledger rows and returns only the new ones. The unique
 * key (payment, type, refundedTotal) makes a retry, a duplicate, or the same
 * event seen again by the reconciliation job a no-op.
 *
 * Refund rows are monotonic. Moyasar's payment object exposes only the
 * cumulative `refunded` (and the latest `refunded_at`), with no per-refund
 * records (https://docs.moyasar.com/api/payments/05-refund-payment). So each
 * row is one observed total. A total at or below the highest one already
 * recorded is never written, so no zero or negative delta can appear. Two
 * refunds made between two reads land as one row holding their sum.
 */
const recordLedger = async (
  tx: Tx,
  attempt: SelectPaymentAttempt,
  payment: MoyasarPayment,
  events: LedgerEvent[],
  decision: Transition | null,
) => {
  const effect: PeriodEffect = decision?.effect ?? "none";
  const inserted: SelectPaymentEvent[] = [];
  for (const event of events) {
    let amount = safeAmount(payment.amount);
    if (event.type === "refunded") {
      // A refund row holds its own delta; the running total is refundedTotal.
      const [previous] = await tx
        .select({ total: max(paymentEvent.refundedTotal) })
        .from(paymentEvent)
        .where(
          and(
            eq(paymentEvent.provider, BillingProvider.MOYASAR),
            eq(paymentEvent.providerPaymentId, payment.id),
            eq(paymentEvent.type, "refunded"),
          ),
        );
      amount = event.refundedTotal - (previous?.total ?? 0);
      if (amount <= 0) continue;
    }
    const [row] = await tx
      .insert(paymentEvent)
      .values({
        provider: BillingProvider.MOYASAR,
        referenceId: attempt.referenceId,
        attemptId: attempt.id,
        providerPaymentId: payment.id,
        type: event.type,
        amount,
        refundedTotal: event.refundedTotal,
        currency: attempt.currency,
        periodEffect: periodEffectOf(event, effect),
        reason: event.reason,
        occurredAt: occurredAt(event, payment),
      })
      .onConflictDoNothing()
      .returning();
    if (row) inserted.push(row);
  }
  return inserted;
};

const applyTransition = async (
  tx: Tx,
  attempt: SelectPaymentAttempt,
  decision: Transition,
  paymentId: string,
): Promise<{ releasedSeat: boolean }> => {
  const now = new Date();
  let releasedSeat = false;
  const links =
    decision.effect === "grant"
      ? await activate(tx, attempt, paymentId, now)
      : {};
  if (decision.effect === "end") {
    await endPeriod(tx, attempt, now);
    releasedSeat = await releaseRefundedFoundingSeat(tx, attempt);
  }
  if (decision.next === "failed") await markRenewedPastDue(tx, attempt, now);

  await tx
    .update(paymentAttempt)
    .set({
      status: decision.next,
      // The payment behind the current status (the paying one once paid).
      providerPaymentId: paymentId,
      failureReason: decision.reason,
      refundedAmount: decision.refundedAmount,
      ...(decision.effect === "grant" ? { paidAt: now, ...links } : {}),
    })
    .where(eq(paymentAttempt.id, attempt.id));
  logger.info(`[moyasar] attempt ${attempt.id} -> ${decision.next}`);
  return { releasedSeat };
};

export interface ProcessPaymentOptions {
  onPaymentEvent?: PaymentEventCallback;
  source?: PaymentEventSource;
  /**
   * The attempt this settlement is for (reconciliation). It is locked
   * directly instead of being routed by the provider's invoice id, and the
   * snapshot must match its stored invoice.
   */
  attemptId?: string;
}

/** One audit row for one new ledger row, in the payment's transaction. */
const emitAudit = async (
  row: SelectPaymentEvent,
  attempt: SelectPaymentAttempt,
  paymentId: string | null,
  source: PaymentEventSource,
  tx: Tx,
  onPaymentEvent?: PaymentEventCallback,
) =>
  onPaymentEvent?.(
    {
      type: `payment.${row.type}`,
      provider: BillingProvider.MOYASAR,
      eventId: row.id,
      referenceId: attempt.referenceId,
      attemptId: attempt.id,
      paymentId,
      variantId: attempt.variantId,
      amount: row.amount,
      currency: row.currency,
      refundedTotal: row.refundedTotal,
      periodEffect: row.periodEffect as BillingPaymentEvent["periodEffect"],
      occurredAt: row.occurredAt.toISOString(),
      source,
      ...(row.reason ? { reason: row.reason } : {}),
    },
    tx,
  );

/**
 * Applies one payment's current state to its attempt. This is the ONE
 * settlement path: the webhook and the reconciliation job both call it.
 * Nothing from a webhook body is trusted beyond the payment id: status,
 * amount, refunded, currency and invoice come from Moyasar's API with our
 * secret key, fetched again while the attempt row is locked so concurrent
 * deliveries for one invoice act on the latest state in order. The ledger
 * rows and the audit callback commit in the same transaction: if either
 * fails, nothing commits and the event is retried (by Moyasar, or by the
 * job's next pass).
 */
/**
 * RULE 1's only effect: a `rejected` ledger row (once per key) and its audit.
 * `paymentId` null = an invoice-level snapshot (the expiry path), keyed as
 * `invoice:<stored invoice id>` in the ledger.
 */
export const rejectSnapshot = async (
  tx: Tx,
  attempt: SelectPaymentAttempt,
  paymentId: string | null,
  reason: string,
  source: PaymentEventSource,
  onPaymentEvent?: PaymentEventCallback,
) => {
  const key = paymentId ?? `invoice:${attempt.providerInvoiceId}`;
  const recorded = await recordLedger(
    tx,
    attempt,
    { id: key, status: "", amount: attempt.amount, currency: attempt.currency },
    [{ type: "rejected", refundedTotal: 0, reason }],
    null,
  );
  for (const row of recorded) {
    await emitAudit(row, attempt, paymentId, source, tx, onPaymentEvent);
  }
};

/**
 * What one settlement did. `rejected_identity` (RULE 1) is a failure for
 * the reconciliation job's scheduling; everything else is a completed check.
 * `recorded` = ledger/audit only (another payment, a content mismatch, an
 * invalid total); `ignored` = nothing to evaluate (unknown id, non-final
 * status).
 */
export type SettleResult =
  | "applied"
  | "recorded"
  | "noop"
  | "ignored"
  | "rejected_identity";

const checkoutAttempt = aliasedTable(paymentAttempt, "checkout_attempt");
const paidPeriod = aliasedTable(subscription, "paid_period");
const renewedPeriod = aliasedTable(subscription, "renewed_period");

/**
 * A paid checkout replaced the customer's running period, so any renewal
 * invoice still open for an earlier-ending period is stale: cancel it at
 * Moyasar so it can no longer be paid (`activate` would grant nothing for
 * it anyway). Best effort: a failure is logged, and the reconciliation job
 * still expires the invoice locally at its deadline.
 */
/**
 * A refund released the workspace's Founding-50 seat (#689): its open
 * renewal invoices priced at the founding price are canceled at Moyasar,
 * so none can still be paid at 50% off. Best effort, after the commit
 * (a provider call never holds a lock): a failure is logged, and the
 * reconciliation job expires the invoice at its deadline.
 */
const cancelFoundingRenewals = async (referenceId: string) => {
  const open = await db
    .select({
      id: paymentAttempt.id,
      invoiceId: paymentAttempt.providerInvoiceId,
    })
    .from(paymentAttempt)
    .where(
      and(
        eq(paymentAttempt.provider, BillingProvider.MOYASAR),
        eq(paymentAttempt.referenceId, referenceId),
        eq(paymentAttempt.founding, true),
        isNotNull(paymentAttempt.renewsSubscriptionId),
        isNotNull(paymentAttempt.providerInvoiceId),
        inArray(paymentAttempt.status, ["pending", "failed", "rejected"]),
        isNull(paymentAttempt.expiredAt),
      ),
    );
  for (const renewal of open) {
    if (!renewal.invoiceId) continue;
    try {
      await cancelInvoice(renewal.invoiceId);
      logger.info(
        `[moyasar] founding renewal ${renewal.id} canceled: founding seat released`,
      );
    } catch (error) {
      logger.error(
        `[moyasar] founding renewal ${renewal.id}: cancel failed (${String(error)}); it can still be paid at the founding price until it expires`,
      );
    }
  }
};

const cancelSupersededRenewals = async (checkoutAttemptId: string) => {
  const stale = await db
    .select({
      id: paymentAttempt.id,
      invoiceId: paymentAttempt.providerInvoiceId,
    })
    .from(paymentAttempt)
    .innerJoin(
      renewedPeriod,
      eq(renewedPeriod.id, paymentAttempt.renewsSubscriptionId),
    )
    .innerJoin(
      checkoutAttempt,
      eq(checkoutAttempt.referenceId, paymentAttempt.referenceId),
    )
    .innerJoin(paidPeriod, eq(paidPeriod.id, checkoutAttempt.subscriptionId))
    .where(
      and(
        eq(checkoutAttempt.id, checkoutAttemptId),
        eq(paymentAttempt.provider, BillingProvider.MOYASAR),
        isNotNull(paymentAttempt.providerInvoiceId),
        inArray(paymentAttempt.status, ["pending", "failed", "rejected"]),
        isNull(paymentAttempt.expiredAt),
        lt(renewedPeriod.periodEndsAt, paidPeriod.periodEndsAt),
      ),
    );
  for (const renewal of stale) {
    if (!renewal.invoiceId) continue;
    try {
      await cancelInvoice(renewal.invoiceId);
      logger.info(
        `[moyasar] renewal ${renewal.id} canceled: superseded by ${checkoutAttemptId}`,
      );
    } catch (error) {
      logger.warn(
        `[moyasar] renewal ${renewal.id}: cancel failed (${String(error)}); it expires at its deadline`,
      );
    }
  }
};

export const processPayment = async (
  paymentId: string,
  { onPaymentEvent, source = "webhook", attemptId }: ProcessPaymentOptions = {},
): Promise<SettleResult> => {
  let targetId = attemptId;
  if (!targetId) {
    // Webhook: route by the invoice Moyasar says the payment belongs to.
    let routing: MoyasarPayment;
    try {
      routing = await fetchPayment(paymentId);
    } catch (error) {
      if (error instanceof MoyasarNotFoundError) {
        logger.warn(`[moyasar] payment ${paymentId} not found, ignoring`);
        return "ignored";
      }
      throw error;
    }
    if (!routing.invoice_id) return "ignored";
    const [target] = await db
      .select({ id: paymentAttempt.id })
      .from(paymentAttempt)
      .where(
        and(
          eq(paymentAttempt.provider, BillingProvider.MOYASAR),
          eq(paymentAttempt.providerInvoiceId, routing.invoice_id),
        ),
      );
    if (!target) {
      logger.warn(`[moyasar] payment ${paymentId} has no checkout, ignoring`);
      return "ignored";
    }
    targetId = target.id;
  }

  /** A paid checkout (not a renewal) that granted a recurring period. */
  const granted: { checkoutId: string | null } = { checkoutId: null };
  /** A refund released the workspace's Founding-50 seat (#689). */
  const released: { referenceId: string | null } = { referenceId: null };
  const result = await db.transaction(async (tx): Promise<SettleResult> => {
    const attempt = await lockAttempt(tx, targetId);
    if (!attempt?.providerInvoiceId) return "ignored";

    let payment: MoyasarPayment;
    try {
      payment = await fetchPayment(paymentId);
    } catch (error) {
      if (!(error instanceof MoyasarNotFoundError)) throw error;
      // An id listed on an invoice that Moyasar does not know: nothing to do.
      logger.warn(`[moyasar] payment ${paymentId} not found, ignoring`);
      return "ignored";
    }

    const invoice = await fetchInvoiceOrEmpty(attempt.providerInvoiceId);

    // RULE 1, before any status is read: the payment must be the one we
    // asked for, on THIS attempt's invoice, and the invoice must be this
    // attempt's. Otherwise nothing changes on any attempt; it is recorded
    // and audited as rejected against the payment we asked about.
    const binding =
      payment.id !== paymentId
        ? "payment"
        : payment.invoice_id !== attempt.providerInvoiceId ||
            invoice.id !== attempt.providerInvoiceId
          ? "invoice"
          : null;
    if (binding) {
      logger.warn(
        `[moyasar] payment ${paymentId} does not match attempt ${attempt.id} (${binding}); recorded as rejected`,
      );
      await rejectSnapshot(
        tx,
        attempt,
        paymentId,
        binding,
        source,
        onPaymentEvent,
      );
      return "rejected_identity";
    }

    const facts = classifyPayment(payment);
    if (!facts) {
      logger.info(`[moyasar] payment ${paymentId}: nothing to record`);
      return "ignored";
    }
    // RULE 3: once paid, only the paying payment can change the attempt.
    const other = otherPaymentReason(attempt, facts, payment.id);
    if (other) {
      const line = `[moyasar] ${other}: payment ${payment.id} on attempt ${attempt.id} (paid by ${attempt.providerPaymentId}); recorded, nothing changed`;
      if (other === "double_payment") {
        logger.error(`${line}; refund it in the Moyasar dashboard`);
      } else {
        logger.warn(line);
      }
      await rejectSnapshot(
        tx,
        attempt,
        payment.id,
        other,
        source,
        onPaymentEvent,
      );
      return "recorded";
    }
    if (facts.kind === "invalid") {
      logger.warn(
        `[moyasar] payment ${payment.id} has an unusable amount/refunded total; recorded as rejected`,
      );
    }
    const mismatch = findMismatch(attempt, payment, invoice);
    if (mismatch) {
      logger.warn(`[moyasar] payment ${payment.id} failed check: ${mismatch}`);
    }

    const decision = transition(attempt, facts, payment.id, mismatch);
    if (decision) {
      const applied = await applyTransition(tx, attempt, decision, payment.id);
      if (applied.releasedSeat) released.referenceId = attempt.referenceId;
    }
    if (
      decision?.effect === "grant" &&
      attempt.interval &&
      !attempt.renewsSubscriptionId
    ) {
      granted.checkoutId = attempt.id;
    }

    const recorded = await recordLedger(
      tx,
      attempt,
      payment,
      ledgerEventsFor(facts, mismatch),
      decision,
    );
    if (!decision && !recorded.length) {
      logger.info(`[moyasar] payment ${payment.id}: no change`);
      return "noop";
    }

    // One audit row per new ledger row: a re-delivery that adds nothing to
    // the ledger is never audited twice.
    for (const row of recorded) {
      await emitAudit(row, attempt, payment.id, source, tx, onPaymentEvent);
    }
    return decision ? "applied" : "recorded";
  });

  // After commit: a provider call never holds the attempt lock, and its
  // failure never undoes the period just granted.
  if (granted.checkoutId) await cancelSupersededRenewals(granted.checkoutId);
  if (released.referenceId) await cancelFoundingRenewals(released.referenceId);
  return result;
};
