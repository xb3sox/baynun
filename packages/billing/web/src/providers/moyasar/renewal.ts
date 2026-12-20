import {
  aliasedTable,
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
  notExists,
  notInArray,
  or,
  sql,
} from "@workspace/db";
import {
  customer,
  paymentAttempt,
  subscription,
  subscriptionCancellation,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { BillingProvider } from "../types";
import { cancelInvoice, createInvoice, fetchInvoice } from "./api";
import { MOYASAR_CURRENCY, resolvePrice } from "./checkout";
import { foundingSeatOf, isFoundingPeriod, planOfVariant } from "./founding";
import { canExpire, SETTLED_STATUSES, UNPAID_STATUSES } from "./lifecycle";
import {
  addInterval,
  isAttemptBusy,
  lockAttempt,
  settledPaymentIds,
} from "./payment";

import type { BillingTx } from "../types";
import type { MoyasarInvoice } from "./api";
import type { SelectPaymentAttempt } from "@workspace/db/schema";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Defaults; every one can be overridden per call (tests, ops tuning). */
export const RENEWAL_DEFAULTS = {
  /** The next period's invoice is issued this long before the current ends. */
  leadMs: 3 * DAY_MS,
  /**
   * An annual period's renewal is issued (and its payer told, #590) this
   * long before the year ends: a year's charge is announced a week ahead.
   */
  annualLeadMs: 7 * DAY_MS,
  /**
   * The renewal invoice stays payable this long after the period ends; a
   * period that ended without one (worker down, invoice error) is still
   * invoiced within this window. Still unpaid at its end, the period is
   * downgraded to Free and the invoice canceled (issue #378).
   */
  graceMs: 7 * DAY_MS,
  /**
   * Dunning (issue #670): the payer is told the renewal is unpaid this long
   * after the period end (days 0, 3 and 6), once each, while it can still be
   * paid. The last one is the final notice before the downgrade.
   */
  dunningAfterMs: [0, 3 * DAY_MS, 6 * DAY_MS] as readonly number[],
  /** Due periods read per query; a pass reads until none are left. */
  batchSize: 25,
  /** A renewal row still without an invoice after this long was abandoned. */
  staleMs: 60 * 60 * 1000,
};

/**
 * The renewal is priced from the catalog when its invoice is issued; this
 * is a period whose price differs from what its current period was paid.
 */
export interface RenewalPriceChange {
  referenceId: string;
  variantId: string;
  /** Minor units paid for the period ending now. */
  previousAmount: number;
  /** Minor units of the renewal invoice. */
  amount: number;
  currency: string;
  /** When the renewed period (and so the old price) ends. */
  periodEndsAt: Date;
  /** The hosted renewal invoice, payable at the new price. */
  invoiceUrl: string;
}

/**
 * The renewal invoice of an annual period, issued `annualLeadMs` before the
 * year ends (#590): its payer is told the date and amount ahead of it.
 */
export interface RenewalNotice {
  referenceId: string;
  variantId: string;
  /** Minor units of the renewal invoice (VAT included). */
  amount: number;
  currency: string;
  /** When the current year ends and the renewed period starts. */
  periodEndsAt: Date;
  /** The hosted renewal invoice. */
  invoiceUrl: string;
}

/** A lapsed period with an unpaid renewal, warned of or downgraded. */
export interface RenewalDowngradeNotice {
  referenceId: string;
  variantId: string;
  /** Minor units of the unpaid renewal invoice. */
  amount: number;
  currency: string;
  /** When the unpaid period ended. */
  periodEndsAt: Date;
  /** When it is (or was) downgraded to Free. */
  downgradesAt: Date;
  /** The hosted renewal invoice (no longer payable once downgraded). */
  invoiceUrl: string | null;
}

/** Which dunning notice: the first, a reminder, or the last before Free. */
export type DunningStage = "first" | "reminder" | "final";

/** A dunning notice for an unpaid renewal (issue #670). */
export interface RenewalDunningNotice extends RenewalDowngradeNotice {
  stage: DunningStage;
}

export interface RenewalOptions extends Partial<typeof RENEWAL_DEFAULTS> {
  /**
   * Where the hosted invoice sends the payer back (success and back): one
   * URL, or one per tenant (its billing page).
   */
  returnUrl: string | ((referenceId: string) => Promise<string> | string);
  /**
   * Called once per renewal invoice issued at a different price than the
   * period it renews, before that invoice can be paid (so the customer is
   * told before the new price applies). A failure is logged; the invoice
   * stays issued.
   */
  onPriceChange?: (notice: RenewalPriceChange) => Promise<void>;
  /**
   * Called once per renewal invoice of an annual period issued before the
   * year ends, unless `onPriceChange` was called for it (that notice names
   * the date and amount too). A failure is logged; the invoice stays.
   */
  onRenewalNotice?: (notice: RenewalNotice) => Promise<void>;
  /**
   * Called at most once per dunning step (`dunningAfterMs` after its period
   * ended) of an unpaid renewal, while it can still be paid; a pass that
   * missed steps sends only the latest due. A failure is logged.
   */
  onDowngradeWarning?: (notice: RenewalDunningNotice) => Promise<void>;
  /** Called once per period downgraded to Free. A failure is logged. */
  onDowngrade?: (notice: RenewalDowngradeNotice) => Promise<void>;
  /** Restrict to these tenants (tests on a shared database). */
  referenceIds?: string[];
  now?: () => Date;
}

export interface RenewalResult {
  /** Renewal invoices issued this pass. */
  invoiced: number;
  /** Ended periods whose renewal invoice is unpaid, moved to `past_due`. */
  pastDue: number;
  /** Periods whose variant can no longer be bought through Moyasar. */
  skipped: number;
  /** Dunning notices sent for unpaid renewals this pass. */
  warned: number;
  /** Lapsed periods downgraded to Free (invoice canceled) this pass. */
  downgraded: number;
  errors: number;
}

const later = aliasedTable(subscription, "later_subscription");
const renewal = aliasedTable(paymentAttempt, "renewal_attempt");

/** A later-ending Moyasar period of the same customer supersedes this one. */
const superseded = () =>
  exists(
    db
      .select({ one: sql`1` })
      .from(later)
      .where(
        and(
          eq(later.customerId, subscription.customerId),
          eq(later.store, BillingProvider.MOYASAR),
          inArray(later.status, ["active", "trialing", "past_due"]),
          gt(later.periodEndsAt, subscription.periodEndsAt),
        ),
      ),
  );

/**
 * The store canceled this period in the cancel flow (issue #585): it is not
 * renewed, and its closed renewal invoice is no overdue debt.
 */
const canceledByStore = () =>
  exists(
    db
      .select({ one: sql`1` })
      .from(subscriptionCancellation)
      .where(
        and(
          eq(subscriptionCancellation.subscriptionId, subscription.id),
          eq(subscriptionCancellation.outcome, "canceled"),
        ),
      ),
  );

/**
 * Locks the period's row. The renewal pass (before it writes a renewal) and
 * the cancel flow (before it records a cancel or downgrade) both take it, so
 * neither acts on what the other is about to change (#585).
 */
const lockPeriod = (tx: BillingTx, subscriptionId: string) =>
  tx
    .select({ id: subscription.id })
    .from(subscription)
    .where(eq(subscription.id, subscriptionId))
    .for("update");

/**
 * Expires an unpaid renewal whose invoice was closed because the store
 * canceled. A no-op once the attempt is paid or no longer unpaid.
 */
export const expireCanceledRenewal = (attemptId: string) =>
  db.transaction(async (tx) => {
    const attempt = await lockAttempt(tx, attemptId);
    if (
      !attempt ||
      !(UNPAID_STATUSES as readonly string[]).includes(attempt.status) ||
      !canExpire(attempt)
    ) {
      return;
    }
    await tx
      .update(paymentAttempt)
      .set({
        status: "expired",
        failureReason: "canceled",
        expiredAt: new Date(),
      })
      .where(eq(paymentAttempt.id, attempt.id));
  });

const tenantFilter = (referenceIds?: string[]) =>
  referenceIds ? inArray(customer.referenceId, referenceIds) : undefined;

/**
 * Moyasar has no subscriptions, so a renewal is the next period's hosted
 * invoice, issued `leadMs` (`annualLeadMs` for a year, whose payer is
 * told first: `onRenewalNotice`) before the paid period ends, or late (up to
 * `graceMs` after it ended) when no pass issued it in time (one per period:
 * the unique `renews_subscription_id` makes a second pass or worker a
 * no-op). Its hosted URL is stored on the attempt; the billing page shows
 * it as "Pay renewal" (Moyasar does not send API-created invoices).
 * No card is stored or charged: the customer pays it like a checkout, and
 * the same webhook / reconciliation path grants the next period, starting
 * where the current one ends (see `activate` in `payment.ts`).
 *
 * A period that ends while its renewal invoice is unpaid moves to
 * `past_due` (no longer active, so free limits apply); paying the invoice
 * later still grants a period, from the payment time.
 *
 * Unpaid `graceMs` after the period end (issue #378), the invoice is
 * canceled at Moyasar and the period ends (`canceled`): the workspace is on
 * Free with no open renewal. The payer is warned at each `dunningAfterMs`
 * step (days 0, 3 and 6) and told at the downgrade. Re-runs are no-ops
 * (conditional writes).
 */
export const renewMoyasarSubscriptions = async (
  options: RenewalOptions,
): Promise<RenewalResult> => {
  const {
    returnUrl,
    onPriceChange,
    onRenewalNotice,
    onDowngradeWarning,
    onDowngrade,
    referenceIds,
    now: clock,
    ...overrides
  } = options;
  const opts = { ...RENEWAL_DEFAULTS, ...overrides };
  const now = clock?.() ?? new Date();
  const result: RenewalResult = {
    invoiced: 0,
    pastDue: 0,
    skipped: 0,
    warned: 0,
    downgraded: 0,
    errors: 0,
  };

  // A pass that died between writing a renewal row and binding its invoice
  // left a row no payment can reach (no invoice id); drop it so the period
  // is renewed again.
  await db
    .delete(paymentAttempt)
    .where(
      and(
        eq(paymentAttempt.provider, BillingProvider.MOYASAR),
        isNotNull(paymentAttempt.renewsSubscriptionId),
        isNull(paymentAttempt.providerInvoiceId),
        eq(paymentAttempt.status, "pending"),
        lt(paymentAttempt.createdAt, new Date(now.getTime() - opts.staleMs)),
        referenceIds
          ? inArray(paymentAttempt.referenceId, referenceIds)
          : undefined,
      ),
    );

  const renewPeriod = async (period: {
    subscriptionId: string;
    periodEndsAt: Date;
    referenceId: string;
    variantId: string;
    paidAmount: number;
    /** The interval of the period ending now (what its lead is keyed on). */
    interval: string | null;
  }) => {
    // Under the period's row lock, which the cancel flow also takes: the
    // answer read here is final until the renewal row is written (#585).
    const written = await db.transaction(async (tx) => {
      await lockPeriod(tx, period.subscriptionId);
      const [answer] = await tx
        .select({
          outcome: subscriptionCancellation.outcome,
          downgradeVariantId: subscriptionCancellation.downgradeVariantId,
        })
        .from(subscriptionCancellation)
        .where(
          eq(subscriptionCancellation.subscriptionId, period.subscriptionId),
        )
        .limit(1);
      if (answer?.outcome === "canceled") return "canceled" as const;
      const downgradeVariantId = answer?.downgradeVariantId ?? null;

      let price: ReturnType<typeof resolvePrice>;
      try {
        price = resolvePrice(downgradeVariantId ?? period.variantId);
      } catch {
        // Not sold through Moyasar any more (or not in SAR): it simply ends.
        logger.warn(
          `[moyasar] renewal of ${period.subscriptionId}: variant not purchasable, skipped`,
        );
        return "skipped" as const;
      }
      if (!price.interval) return "skipped" as const;

      // Founding-50 (#689): the next period starts where this one ends; it
      // is at the founding price only if it also ends inside the seat's 24
      // months on the same plan, at list price from then on (strict, no
      // proration; `onPriceChange` tells the payer before it can be paid).
      const isFounding =
        price.foundingAmount !== null &&
        isFoundingPeriod(
          await foundingSeatOf(tx, period.referenceId),
          planOfVariant(price.variantId),
          addInterval(period.periodEndsAt, price.interval),
        );

      const [row] = await tx
        .insert(paymentAttempt)
        .values({
          provider: BillingProvider.MOYASAR,
          referenceId: period.referenceId,
          variantId: price.variantId,
          amount:
            isFounding && price.foundingAmount !== null
              ? price.foundingAmount
              : price.amount,
          currency: MOYASAR_CURRENCY,
          interval: price.interval,
          renewsSubscriptionId: period.subscriptionId,
          founding: isFounding,
        })
        .onConflictDoNothing()
        .returning();
      return row ? { attempt: row, downgradeVariantId } : null;
    });
    if (written === "skipped") {
      result.skipped += 1;
      return;
    }
    // Canceled after this batch was read, or another worker issued it first.
    if (written === "canceled" || !written) return;
    const { attempt, downgradeVariantId } = written;

    let invoiceUrl: string;
    try {
      const backUrl =
        typeof returnUrl === "string"
          ? returnUrl
          : await returnUrl(attempt.referenceId);
      const invoice = await createInvoice({
        amount: attempt.amount,
        currency: attempt.currency,
        description: `Baynun ${attempt.variantId} renewal`,
        success_url: backUrl,
        back_url: backUrl,
        // Payable through the grace after the period end, never past the
        // downgrade (a late invoice is payable for what is left of it).
        expired_at: new Date(
          period.periodEndsAt.getTime() + opts.graceMs,
        ).toISOString(),
        metadata: {
          attemptId: attempt.id,
          referenceId: attempt.referenceId,
          variantId: attempt.variantId,
        },
      });
      if (
        !invoice.url ||
        invoice.amount !== attempt.amount ||
        invoice.currency?.toUpperCase() !== attempt.currency
      ) {
        throw new Error("invoice does not match the requested renewal");
      }
      await db
        .update(paymentAttempt)
        .set({
          providerInvoiceId: invoice.id,
          providerInvoiceUrl: invoice.url,
        })
        .where(eq(paymentAttempt.id, attempt.id));
      logger.info(
        `[moyasar] renewal ${attempt.id} issued for ${period.subscriptionId}`,
      );
      invoiceUrl = invoice.url;
    } catch (error) {
      // No invoice is bound to it, so no payment can reach it: drop the row
      // so the next pass issues the renewal again.
      await db.delete(paymentAttempt).where(eq(paymentAttempt.id, attempt.id));
      logger.error(
        `[moyasar] renewal of ${period.subscriptionId} failed: ${String(error)}`,
      );
      result.errors += 1;
      return;
    }

    result.invoiced += 1;

    // A downgrade the store chose is not a catalog price change.
    if (
      onPriceChange &&
      !downgradeVariantId &&
      attempt.amount !== period.paidAmount
    ) {
      try {
        await onPriceChange({
          referenceId: attempt.referenceId,
          variantId: attempt.variantId,
          previousAmount: period.paidAmount,
          amount: attempt.amount,
          currency: attempt.currency,
          periodEndsAt: period.periodEndsAt,
          invoiceUrl,
        });
      } catch (error) {
        logger.error(
          `[moyasar] price change notice for renewal ${attempt.id} failed: ${String(error)}`,
        );
      }
      return;
    }
    // A year ending is announced before its renewal can be paid (#590);
    // one already over is the overdue flow's (it is past due, not ahead).
    if (
      !onRenewalNotice ||
      period.interval !== "year" ||
      period.periodEndsAt.getTime() <= now.getTime()
    ) {
      return;
    }
    try {
      await onRenewalNotice({
        referenceId: attempt.referenceId,
        variantId: attempt.variantId,
        amount: attempt.amount,
        currency: attempt.currency,
        periodEndsAt: period.periodEndsAt,
        invoiceUrl,
      });
    } catch (error) {
      logger.error(
        `[moyasar] renewal notice for renewal ${attempt.id} failed: ${String(error)}`,
      );
    }
  };

  // Periods handled this pass (skipped or failed) are not read again.
  const seen: string[] = [];
  const dueBatch = () =>
    db
      .select({
        subscriptionId: subscription.id,
        periodEndsAt: subscription.periodEndsAt,
        referenceId: paymentAttempt.referenceId,
        variantId: subscription.variantId,
        paidAmount: paymentAttempt.amount,
        interval: paymentAttempt.interval,
      })
      .from(subscription)
      .innerJoin(customer, eq(customer.id, subscription.customerId))
      // The attempt that paid this period.
      .innerJoin(
        paymentAttempt,
        eq(paymentAttempt.subscriptionId, subscription.id),
      )
      .where(
        and(
          eq(subscription.store, BillingProvider.MOYASAR),
          eq(subscription.status, "active"),
          // Ending within the lead (a year's is longer), or ended within
          // the grace without one.
          gt(subscription.periodEndsAt, new Date(now.getTime() - opts.graceMs)),
          or(
            lte(
              subscription.periodEndsAt,
              new Date(now.getTime() + opts.leadMs),
            ),
            and(
              eq(paymentAttempt.interval, "year"),
              lte(
                subscription.periodEndsAt,
                new Date(now.getTime() + opts.annualLeadMs),
              ),
            ),
          ),
          inArray(paymentAttempt.status, [...SETTLED_STATUSES]),
          isNotNull(paymentAttempt.interval),
          notExists(
            db
              .select({ one: sql`1` })
              .from(renewal)
              .where(eq(renewal.renewsSubscriptionId, subscription.id)),
          ),
          sql`not ${superseded()}`,
          sql`not ${canceledByStore()}`,
          seen.length ? notInArray(subscription.id, seen) : undefined,
          tenantFilter(referenceIds),
        ),
      )
      .orderBy(asc(subscription.periodEndsAt))
      .limit(opts.batchSize);

  for (let due = await dueBatch(); due.length; due = await dueBatch()) {
    for (const period of due) {
      seen.push(period.subscriptionId);
      await renewPeriod(period);
    }
  }

  // Ended periods whose renewal invoice is still unpaid.
  const lapsed = await db
    .update(subscription)
    .set({ status: "past_due" })
    .where(
      and(
        eq(subscription.store, BillingProvider.MOYASAR),
        eq(subscription.status, "active"),
        lte(subscription.periodEndsAt, now),
        sql`not ${superseded()}`,
        sql`not ${canceledByStore()}`,
        exists(
          db
            .select({ one: sql`1` })
            .from(renewal)
            .where(
              and(
                eq(renewal.renewsSubscriptionId, subscription.id),
                inArray(renewal.status, [...UNPAID_STATUSES]),
              ),
            ),
        ),
        referenceIds
          ? exists(
              db
                .select({ one: sql`1` })
                .from(customer)
                .where(
                  and(
                    eq(customer.id, subscription.customerId),
                    inArray(customer.referenceId, referenceIds),
                  ),
                ),
            )
          : undefined,
      ),
    )
    .returning({ id: subscription.id });
  result.pastDue = lapsed.length;
  if (lapsed.length) {
    logger.info(`[moyasar] ${lapsed.length} period(s) moved to past_due`);
  }

  // Dunning: one notice per step while the renewal can still be paid.
  const steps = [...opts.dunningAfterMs].sort((a, b) => a - b);
  const DUNNED_STATUSES = ["pending", "failed", "rejected"] as const;
  const downgradeFrom = new Date(now.getTime() - opts.graceMs);
  if (steps.length) {
    for (const row of await lapsedRenewals(
      and(
        lte(subscription.periodEndsAt, new Date(now.getTime() - steps[0]!)),
        gt(subscription.periodEndsAt, downgradeFrom),
        inArray(renewal.status, [...DUNNED_STATUSES]),
      ),
      referenceIds,
    )) {
      const elapsed = now.getTime() - row.periodEndsAt.getTime();
      // The latest step due (steps are sorted).
      const step = steps.filter((after) => after <= elapsed).length - 1;
      if (step < 0) continue;
      const stepAt = new Date(row.periodEndsAt.getTime() + steps[step]!);
      // `downgradeWarnedAt` is when the last notice went out: a step is due
      // until a notice is sent at or after its time. The conditional write
      // claims it: one per step, even with several workers, and only while
      // still unpaid (paid since the read: no notice).
      const claimed = await db
        .update(paymentAttempt)
        .set({ downgradeWarnedAt: now })
        .where(
          and(
            eq(paymentAttempt.id, row.attemptId),
            inArray(paymentAttempt.status, [...DUNNED_STATUSES]),
            or(
              isNull(paymentAttempt.downgradeWarnedAt),
              lt(paymentAttempt.downgradeWarnedAt, stepAt),
            ),
          ),
        )
        .returning({ id: paymentAttempt.id });
      if (!claimed.length) continue;
      result.warned += 1;
      await notify("warning", onDowngradeWarning, {
        ...noticeOf(row, new Date(row.periodEndsAt.getTime() + opts.graceMs)),
        stage: stageOf(step, steps.length),
      });
    }
  }

  // Past the grace: the open invoice is canceled, then the period ends.
  for (const row of await lapsedRenewals(
    lte(subscription.periodEndsAt, downgradeFrom),
    referenceIds,
  )) {
    try {
      // null: no invoice, or Moyasar no longer takes payments on it.
      const paid = row.invoiceId ? await closeInvoice(row.invoiceId) : null;
      const downgraded = await db.transaction(async (tx) => {
        const attempt = await lockAttempt(tx, row.attemptId);
        // Paid (or refunded) since it was read: nothing to downgrade.
        if (
          !attempt ||
          !(UNPAID_STATUSES as readonly string[]).includes(attempt.status)
        ) {
          return false;
        }
        // The invoice took a payment, but the attempt is unpaid. Every
        // listed payment already settled for good here (refunded or voided
        // before the capture was seen, amount/currency/metadata off) means
        // no capture is left to grant the period: downgrade. Otherwise a
        // capture is not applied yet; the webhook / reconciliation grants
        // the period, or settles it as unpaid for a later pass.
        if (paid && !(await capturesSettled(paid, attempt, tx))) {
          return false;
        }
        if (!paid && canExpire(attempt)) {
          await tx
            .update(paymentAttempt)
            .set({
              status: "expired",
              failureReason: "canceled",
              expiredAt: now,
            })
            .where(eq(paymentAttempt.id, attempt.id));
        }
        const ended = await tx
          .update(subscription)
          .set({ status: "canceled" })
          .where(
            and(
              eq(subscription.id, row.subscriptionId),
              eq(subscription.status, "past_due"),
            ),
          )
          .returning({ id: subscription.id });
        return ended.length > 0;
      });
      if (!downgraded) continue;
      result.downgraded += 1;
      logger.info(
        `[moyasar] period ${row.subscriptionId} downgraded to free: renewal ${row.attemptId} unpaid`,
      );
      await notify("downgrade", onDowngrade, noticeOf(row, now));
    } catch (error) {
      if (isAttemptBusy(error)) continue; // next pass
      result.errors += 1;
      logger.error(
        `[moyasar] downgrade of ${row.subscriptionId} failed: ${String(error)}`,
      );
    }
  }
  return result;
};

/**
 * `past_due` Moyasar periods (not superseded) with their unpaid renewal,
 * filtered by `where`.
 */
const lapsedRenewals = (
  where: ReturnType<typeof and>,
  referenceIds?: string[],
) =>
  db
    .select({
      subscriptionId: subscription.id,
      periodEndsAt: subscription.periodEndsAt,
      attemptId: renewal.id,
      referenceId: renewal.referenceId,
      variantId: renewal.variantId,
      amount: renewal.amount,
      currency: renewal.currency,
      invoiceId: renewal.providerInvoiceId,
      invoiceUrl: renewal.providerInvoiceUrl,
    })
    .from(subscription)
    .innerJoin(renewal, eq(renewal.renewsSubscriptionId, subscription.id))
    .where(
      and(
        eq(subscription.store, BillingProvider.MOYASAR),
        eq(subscription.status, "past_due"),
        inArray(renewal.status, [...UNPAID_STATUSES]),
        sql`not ${superseded()}`,
        sql`not ${canceledByStore()}`,
        referenceIds ? inArray(renewal.referenceId, referenceIds) : undefined,
        where,
      ),
    )
    .orderBy(asc(subscription.periodEndsAt));

/** Runs a notice callback; a failure is logged, never thrown. */
const notify = async <N extends RenewalDowngradeNotice>(
  kind: "warning" | "downgrade",
  callback: ((notice: N) => Promise<void>) | undefined,
  notice: N,
) => {
  try {
    await callback?.(notice);
  } catch (error) {
    logger.error(
      `[moyasar] downgrade ${kind} notice for ${notice.referenceId} failed: ${String(error)}`,
    );
  }
};

/** The last step is the final notice (even when it is the only one). */
const stageOf = (step: number, count: number): DunningStage => {
  if (step === count - 1) return "final";
  return step === 0 ? "first" : "reminder";
};

type LapsedRenewal = Awaited<ReturnType<typeof lapsedRenewals>>[number];

const noticeOf = (
  row: LapsedRenewal,
  downgradesAt: Date,
): RenewalDowngradeNotice => ({
  referenceId: row.referenceId,
  variantId: row.variantId,
  amount: row.amount,
  currency: row.currency,
  periodEndsAt: row.periodEndsAt,
  downgradesAt,
  invoiceUrl: row.invoiceUrl,
});

/** Invoice statuses Moyasar may still take a payment on. */
const PAYABLE_INVOICE_STATUSES = new Set(["initiated", "failed"]);

/**
 * Makes the invoice unpayable at Moyasar. Returns the invoice when it was
 * paid (the caller checks whether that payment can still grant the period),
 * null once no payment can be taken any more (canceled, expired, refunded,
 * voided or any other closed status). Throws while it may still be payable
 * or its identity does not match, so the downgrade is retried next pass.
 */
export const closeInvoice = async (
  invoiceId: string,
): Promise<MoyasarInvoice | null> => {
  try {
    const canceled = await cancelInvoice(invoiceId);
    if (canceled.status === "canceled") return null;
  } catch (error) {
    // Already closed or paid (Moyasar refuses the cancel): read it.
    logger.warn(
      `[moyasar] cancel of renewal invoice ${invoiceId} failed: ${String(error)}`,
    );
  }
  const invoice = await fetchInvoice(invoiceId);
  // RULE 1: another invoice's object decides nothing.
  if (invoice.id !== invoiceId) {
    throw new Error(`renewal invoice ${invoiceId} answered as ${invoice.id}`);
  }
  if (PAYABLE_INVOICE_STATUSES.has(invoice.status)) {
    throw new Error(`renewal invoice ${invoiceId} is still ${invoice.status}`);
  }
  return invoice.status === "paid" ? invoice : null;
};

/**
 * Every payment the paid invoice lists has a final outcome recorded on the
 * (unpaid) attempt, so none of them is a capture still to be applied.
 */
const capturesSettled = async (
  invoice: MoyasarInvoice,
  attempt: SelectPaymentAttempt,
  reader: Pick<typeof db, "select">,
) => {
  const listed = (invoice.payments ?? [])
    .map((payment) => payment?.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  // A paid invoice without payments: never downgrade on a missing list.
  if (!listed.length) return false;
  const settled = await settledPaymentIds(attempt, reader);
  return listed.every((id) => settled.has(id));
};
