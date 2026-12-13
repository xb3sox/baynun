import { randomUUID } from "node:crypto";

import {
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "@workspace/db";
import { order, paymentAttempt, subscription } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { BillingProvider } from "../types";
import { fetchInvoice, MoyasarApiError, MoyasarNotFoundError } from "./api";
import { INVOICE_TTL_MS } from "./checkout";
import { canExpire, SETTLED_STATUSES } from "./lifecycle";
import {
  isAttemptBusy,
  lockAttempt,
  processPayment,
  rejectSnapshot,
  settledPaymentIds,
} from "./payment";
import { RENEWAL_DEFAULTS } from "./renewal";

import type { PaymentEventCallback } from "../types";
import type { MoyasarInvoice } from "./api";
import type { SelectPaymentAttempt } from "@workspace/db/schema";

/** Defaults; every one can be overridden per call (tests, ops tuning). */
export const RECONCILE_DEFAULTS = {
  /** Rows processed per pass (each claimed just before it is processed). */
  batchSize: 25,
  /** A checkout younger than this is left to its webhook. */
  pendingAfterMs: 10 * 60 * 1000,
  /** Unpaid invoices are re-checked this often until they expire. */
  pendingRecheckMs: 15 * 60 * 1000,
  /**
   * A paid attempt is re-checked for missed refunds/voids for as long as its
   * subscription or order still grants access: every `paidRecheckMs` while
   * it was paid within `recentPaidMs`, then every `paidLateRecheckMs`.
   */
  paidRecheckMs: 12 * 60 * 60 * 1000,
  recentPaidMs: 45 * 24 * 60 * 60 * 1000,
  paidLateRecheckMs: 7 * 24 * 60 * 60 * 1000,
  /**
   * A claimed row is invisible to other workers this long. One row takes at
   * most a few provider calls (10 s timeout each); if it still outlives the
   * lease, the claim token fences the stale worker's schedule write.
   */
  leaseMs: 10 * 60 * 1000,
  /** Backoff after a provider error: base * 2^failures, capped. */
  backoffBaseMs: 5 * 60 * 1000,
  backoffMaxMs: 6 * 60 * 60 * 1000,
  /** Retry soon when a webhook holds the attempt right now. */
  busyRetryMs: 60 * 1000,
  /** Next look at an invoice whose payment list did not fit one pass. */
  continueMs: 60 * 1000,
  /** Invoice payments re-fetched per pass; the rest continue next pass. */
  maxPaymentsPerInvoice: 10,
  /** After `expired_at`, wait this long before expiring locally. */
  expiryGraceMs: 30 * 60 * 1000,
};

export interface ReconcileOptions extends Partial<typeof RECONCILE_DEFAULTS> {
  /** Restrict to these tenants (tests on a shared database). */
  referenceIds?: string[];
  onPaymentEvent?: PaymentEventCallback;
  now?: () => Date;
}

export interface ReconcileResult {
  claimed: number;
  /** Rows whose state was re-checked without a provider error. */
  checked: number;
  expired: number;
  busy: number;
  errors: number;
  /** Moyasar answered 429: the pass stopped early; the caller should wait. */
  rateLimited: boolean;
}

/**
 * `mismatch`: a provider object failed RULE 1; scheduled as a failure.
 * `partial`: more listed payments than the per-pass budget; continued soon.
 */
type RowOutcome = "checked" | "expired" | "mismatch" | "partial";

const UNPAID_RECHECK = ["pending", "failed", "rejected"] as const;

/** The subscription or order this attempt paid for still grants access. */
const grantActive = (now: Date) =>
  or(
    exists(
      db
        .select({ one: sql`1` })
        .from(subscription)
        .where(
          and(
            eq(subscription.id, paymentAttempt.subscriptionId),
            inArray(subscription.status, ["active", "trialing"]),
            gt(subscription.periodEndsAt, now),
          ),
        ),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(order)
        .where(
          and(
            eq(order.id, paymentAttempt.orderId),
            eq(order.status, "succeeded"),
          ),
        ),
    ),
  );

/**
 * Claims ONE due row, just before it is processed: `FOR UPDATE SKIP LOCKED`
 * picks it, and the same statement leases it (`next_reconcile_at` moves
 * forward) and stamps this pass's claim token. A second worker skips the
 * locked row or, once committed, sees it as not due. A crashed or slow
 * worker's lease runs out and another may claim it; the token then fences
 * the old worker's write (see `schedule`).
 */
const claimOne = async (
  now: Date,
  opts: typeof RECONCILE_DEFAULTS,
  token: string,
  referenceIds?: string[],
) => {
  const due = and(
    eq(paymentAttempt.provider, BillingProvider.MOYASAR),
    isNotNull(paymentAttempt.providerInvoiceId),
    or(
      isNull(paymentAttempt.nextReconcileAt),
      lte(paymentAttempt.nextReconcileAt, now),
    ),
    or(
      // (a) unpaid invoices, until they are paid or expire
      and(
        inArray(paymentAttempt.status, [...UNPAID_RECHECK]),
        // An invoice we expired once is never re-checked (RULE 2); a late
        // capture still reaches it through the webhook.
        isNull(paymentAttempt.expiredAt),
        lt(
          paymentAttempt.createdAt,
          new Date(now.getTime() - opts.pendingAfterMs),
        ),
      ),
      // (b) paid periods, while their grant lasts
      and(
        inArray(paymentAttempt.status, [...SETTLED_STATUSES]),
        isNotNull(paymentAttempt.providerPaymentId),
        grantActive(now),
      ),
    ),
    referenceIds
      ? inArray(paymentAttempt.referenceId, referenceIds)
      : undefined,
  );

  const candidate = db
    .select({ id: paymentAttempt.id })
    .from(paymentAttempt)
    .where(due)
    .orderBy(
      sql`${paymentAttempt.nextReconcileAt} asc nulls first`,
      asc(paymentAttempt.createdAt),
    )
    .limit(1)
    .for("update", { skipLocked: true });

  const [row] = await db
    .update(paymentAttempt)
    .set({
      nextReconcileAt: new Date(now.getTime() + opts.leaseMs),
      reconcileClaim: token,
    })
    .where(inArray(paymentAttempt.id, candidate))
    .returning();
  return row ?? null;
};

/**
 * Writes the next check and releases the claim, but only while this pass
 * still owns it: a worker whose lease ran out and was re-claimed writes
 * nothing, so it can never overwrite the newer lease or backoff.
 */
const schedule = async (
  id: string,
  token: string,
  at: Date,
  failures: number,
) => {
  const rows = await db
    .update(paymentAttempt)
    .set({
      nextReconcileAt: at,
      reconcileFailures: failures,
      reconcileClaim: null,
    })
    .where(
      and(eq(paymentAttempt.id, id), eq(paymentAttempt.reconcileClaim, token)),
    )
    .returning({ id: paymentAttempt.id });
  if (!rows.length) {
    logger.warn(`[moyasar] reconcile ${id}: lease lost, schedule skipped`);
  }
};

/**
 * Our own deadline when the invoice does not state one: a checkout's TTL,
 * or for a renewal the end of the period it renews plus the renewal grace
 * (what `renewMoyasarSubscriptions` asks Moyasar for), never the 24h TTL.
 */
const ownDeadline = async (
  attempt: SelectPaymentAttempt,
  reader: Pick<typeof db, "select"> = db,
) => {
  if (!attempt.renewsSubscriptionId) {
    return attempt.createdAt.getTime() + INVOICE_TTL_MS;
  }
  const [renewed] = await reader
    .select({ periodEndsAt: subscription.periodEndsAt })
    .from(subscription)
    .where(eq(subscription.id, attempt.renewsSubscriptionId));
  // The invoice is payable until the downgrade, however late it was issued.
  const from = renewed?.periodEndsAt.getTime() ?? attempt.createdAt.getTime();
  return from + RENEWAL_DEFAULTS.graceMs;
};

/** Moyasar's word first; our own deadline (+ grace) if it never flips. */
const invoiceHasExpired = async (
  invoice: MoyasarInvoice,
  attempt: SelectPaymentAttempt,
  now: Date,
  graceMs: number,
  reader?: Pick<typeof db, "select">,
) => {
  if (invoice.status === "expired" || invoice.status === "canceled") {
    return true;
  }
  if (invoice.status !== "initiated" && invoice.status !== "failed") {
    return false;
  }
  const stated = invoice.expired_at ? new Date(invoice.expired_at) : null;
  const deadline =
    stated && !Number.isNaN(stated.getTime())
      ? stated.getTime()
      : await ownDeadline(attempt, reader);
  return now.getTime() > deadline + graceMs;
};

/**
 * Marks an unpaid attempt expired, under its row lock and against the invoice
 * re-fetched under that lock. A payment that captures later still pays it
 * (expired → paid is allowed), so this never strands money.
 */
const expireAttempt = async (
  attemptId: string,
  now: Date,
  opts: typeof RECONCILE_DEFAULTS,
  onPaymentEvent?: PaymentEventCallback,
): Promise<RowOutcome> =>
  db.transaction(async (tx) => {
    const attempt = await lockAttempt(tx, attemptId);
    // Verified settlements ran first: a capture they applied has already
    // made the attempt paid, so it no longer qualifies.
    if (!attempt?.providerInvoiceId || !canExpire(attempt)) {
      return "checked";
    }
    const invoice = await fetchInvoice(attempt.providerInvoiceId);
    // RULE 1: an invoice object that is not this attempt's decides nothing.
    if (invoice.id !== attempt.providerInvoiceId) {
      await rejectSnapshot(
        tx,
        attempt,
        null,
        "invoice",
        "reconcile",
        onPaymentEvent,
      );
      return "mismatch";
    }
    if (
      !(await invoiceHasExpired(invoice, attempt, now, opts.expiryGraceMs, tx))
    ) {
      return "checked";
    }
    const reason = invoice.status === "canceled" ? "canceled" : "expired";
    await tx
      .update(paymentAttempt)
      .set({ status: "expired", failureReason: reason, expiredAt: now })
      .where(eq(paymentAttempt.id, attempt.id));
    await onPaymentEvent?.(
      {
        type: "payment.expired",
        provider: BillingProvider.MOYASAR,
        referenceId: attempt.referenceId,
        attemptId: attempt.id,
        paymentId: null,
        variantId: attempt.variantId,
        amount: attempt.amount,
        currency: attempt.currency,
        periodEffect: "none",
        occurredAt: now.toISOString(),
        source: "reconcile",
        reason,
      },
      tx,
    );
    logger.info(`[moyasar] attempt ${attempt.id} -> expired`);
    return "expired";
  });

/**
 * One row: settle every payment of an unpaid invoice (a missed
 * `payment_paid` activates through the same `processPayment` the webhook
 * uses), expire it once Moyasar says so, or re-check the paying payment of a
 * paid period for a missed refund/void.
 */
const reconcileAttempt = async (
  attempt: SelectPaymentAttempt,
  now: Date,
  opts: typeof RECONCILE_DEFAULTS,
  onPaymentEvent?: PaymentEventCallback,
): Promise<RowOutcome> => {
  const settle = { onPaymentEvent, source: "reconcile" as const };

  // A paid period: re-check its paying payment for a missed refund/void.
  if (
    (SETTLED_STATUSES as readonly string[]).includes(attempt.status) &&
    attempt.providerPaymentId
  ) {
    const result = await processPayment(attempt.providerPaymentId, {
      ...settle,
      attemptId: attempt.id,
    });
    return result === "rejected_identity" ? "mismatch" : "checked";
  }

  const invoice = await fetchInvoice(attempt.providerInvoiceId!);
  // RULE 1: read nothing (payments, status) from another invoice's object.
  if (invoice.id !== attempt.providerInvoiceId) {
    await db.transaction(async (tx) => {
      const locked = await lockAttempt(tx, attempt.id);
      if (locked) {
        await rejectSnapshot(
          tx,
          locked,
          null,
          "invoice",
          "reconcile",
          onPaymentEvent,
        );
      }
    });
    return "mismatch";
  }
  // The embedded payment objects are not verified: only their ids are
  // used, each re-fetched and checked by the settlement path. Ids already
  // settled for good on this attempt (a final ledger row) need no re-fetch;
  // the rest are fetched up to the per-pass budget, never silently dropped.
  const listed = [
    ...new Set(
      (invoice.payments ?? [])
        .map((p) => p?.id)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];
  const done = await settledPaymentIds(attempt);
  const open = listed.filter((id) => !done.has(id));
  const batch = open.slice(0, opts.maxPaymentsPerInvoice);
  for (const id of batch) {
    const result = await processPayment(id, {
      ...settle,
      attemptId: attempt.id,
    });
    if (result === "rejected_identity") return "mismatch";
  }
  if (open.length > batch.length) {
    // Not every listed payment is accounted for: never expire yet; the
    // next pass continues with the rest.
    return "partial";
  }

  // Every listed payment is verified (this pass or an earlier one). Expiry
  // is decided from the verified invoice status (re-checked under the lock)
  // and the attempt state those verified settlements left behind.
  if (await invoiceHasExpired(invoice, attempt, now, opts.expiryGraceMs)) {
    return expireAttempt(attempt.id, now, opts, onPaymentEvent);
  }
  return "checked";
};

/** A provider object did not match the attempt (already recorded). */
class SnapshotMismatchError extends Error {
  override name = "SnapshotMismatchError";
}

const errorLabel = (error: unknown) =>
  error instanceof MoyasarApiError
    ? `moyasar ${error.upstreamStatus}`
    : error instanceof Error
      ? error.name
      : "error";

/** When a successfully checked row is looked at next. */
const nextCheck = (
  attempt: SelectPaymentAttempt,
  now: Date,
  opts: typeof RECONCILE_DEFAULTS,
) => {
  if (!(SETTLED_STATUSES as readonly string[]).includes(attempt.status)) {
    return new Date(now.getTime() + opts.pendingRecheckMs);
  }
  const recent =
    attempt.paidAt !== null &&
    attempt.paidAt.getTime() > now.getTime() - opts.recentPaidMs;
  return new Date(
    now.getTime() + (recent ? opts.paidRecheckMs : opts.paidLateRecheckMs),
  );
};

/**
 * One reconciliation pass over Moyasar payment attempts: up to `batchSize`
 * rows, each claimed right before it is processed. Safe to run from several
 * workers at once (SKIP LOCKED claim + lease + fenced writes) and alongside
 * webhooks (each settlement takes the attempt's row lock NOWAIT; a busy row
 * is retried shortly). Logs counts and ids only.
 */
export const reconcileMoyasarPayments = async (
  options: ReconcileOptions = {},
): Promise<ReconcileResult> => {
  const { referenceIds, onPaymentEvent, now: clock, ...overrides } = options;
  const opts = { ...RECONCILE_DEFAULTS, ...overrides };
  // Read per claim and per completion: a row reached late in a long pass
  // gets a full lease, and its next check counts from when it finished.
  const readClock = () => clock?.() ?? new Date();
  const token = randomUUID();
  const result: ReconcileResult = {
    claimed: 0,
    checked: 0,
    expired: 0,
    busy: 0,
    errors: 0,
    rateLimited: false,
  };

  while (result.claimed < opts.batchSize && !result.rateLimited) {
    const claimedAt = readClock();
    const attempt = await claimOne(claimedAt, opts, token, referenceIds);
    if (!attempt) break;
    result.claimed += 1;
    try {
      const outcome = await reconcileAttempt(
        attempt,
        claimedAt,
        opts,
        onPaymentEvent,
      );
      if (outcome === "mismatch") {
        // Not a successful check: back off and keep counting failures.
        throw new SnapshotMismatchError();
      }
      if (outcome === "expired") result.expired += 1;
      result.checked += 1;
      const finishedAt = readClock();
      await schedule(
        attempt.id,
        token,
        outcome === "partial"
          ? new Date(finishedAt.getTime() + opts.continueMs)
          : nextCheck(attempt, finishedAt, opts),
        0,
      );
    } catch (error) {
      const now = readClock();
      if (isAttemptBusy(error)) {
        result.busy += 1;
        await schedule(
          attempt.id,
          token,
          new Date(now.getTime() + opts.busyRetryMs),
          attempt.reconcileFailures,
        );
        continue;
      }
      if (error instanceof MoyasarApiError && error.upstreamStatus === 429) {
        // Stop the pass: nothing more is claimed until the caller waits.
        result.rateLimited = true;
      }
      if (error instanceof MoyasarNotFoundError) {
        logger.warn(`[moyasar] reconcile ${attempt.id}: not found at Moyasar`);
      }
      result.errors += 1;
      const failures = attempt.reconcileFailures + 1;
      const delay = Math.min(
        opts.backoffBaseMs * 2 ** Math.min(failures - 1, 16),
        opts.backoffMaxMs,
      );
      logger.warn(
        `[moyasar] reconcile ${attempt.id} failed (${errorLabel(error)}); retry in ${Math.round(delay / 1000)}s`,
      );
      await schedule(
        attempt.id,
        token,
        new Date(now.getTime() + delay),
        failures,
      );
    }
  }

  return result;
};
