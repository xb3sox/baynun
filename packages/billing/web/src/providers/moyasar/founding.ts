import {
  FOUNDING_OFFER,
  findPlanByVariantId,
  isFoundingOfferOpen,
} from "@workspace/billing";
import { and, eq, inArray, isNull, lt, ne } from "@workspace/db";
import {
  foundingSeat,
  organization,
  paymentAttempt,
} from "@workspace/db/schema";
import { logger } from "@workspace/shared/logger";

import { BillingProvider } from "../types";
import { SETTLED_STATUSES } from "./lifecycle";

import type { BillingTx } from "../types";
import type {
  SelectFoundingSeat,
  SelectPaymentAttempt,
} from "@workspace/db/schema";

/**
 * Founding-50 at checkout (#689). The first `FOUNDING_OFFER.stores`
 * workspaces to pay for a plan before `FOUNDING_OFFER.signBefore` (Riyadh
 * midnight) pay `foundingPrice()` on that plan for `FOUNDING_OFFER.months`
 * months from their first founding payment, monthly or yearly.
 *
 * Race safety comes from the table, like `trial_redemption` (#669): the
 * seat number is the primary key (bounded 1..50 by a check), so of two
 * checkouts inserting the last free seat one inserts and the other's
 * `on conflict do nothing` returns nothing; it then reads again and finds
 * every seat taken. One row per workspace (unique), so retries and
 * concurrent checkouts of one workspace share its seat.
 *
 * A checkout only reserves a seat (`startsAt` null); an unpaid reservation
 * is released once its invoice can no longer be paid (`reservationTtlMs`),
 * so abandoned checkouts do not use up the 50. The first paid founding
 * checkout starts the seat. A full refund or void of that payment, with no
 * other founding payment of the workspace kept, releases it again.
 */

/** The plan a variant belongs to; null for top-ups and unknown ids. */
export const planOfVariant = (variantId: string) =>
  findPlanByVariantId(variantId).plan?.id ?? null;

/** The workspace's seat, reserved or started; null without one. */
export const foundingSeatOf = async (
  tx: BillingTx,
  workspaceId: string,
): Promise<SelectFoundingSeat | null> => {
  const [seat] = await tx
    .select()
    .from(foundingSeat)
    .where(eq(foundingSeat.workspaceId, workspaceId))
    .limit(1);
  return seat ?? null;
};

/**
 * A period starting closer than this to the window's end is at list price.
 * Month ends are clamped (Jan 31 -> Feb 28 -> Mar 28), so a chain of 24
 * monthly periods can end up to 3 days before `startsAt + 24 months`; this
 * keeps that drift from buying a 25th founding month.
 */
export const FOUNDING_END_MARGIN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Whether a started seat prices a period of `planId` starting at
 * `periodStartsAt`: the same plan, starting at least
 * `FOUNDING_END_MARGIN_MS` before the 24 months end. A period that starts
 * inside the window is charged the founding price for its whole length
 * (a year starting in month 20 included).
 */
export const isFoundingPeriod = (
  seat: SelectFoundingSeat | null,
  planId: string | null,
  periodStartsAt: Date,
) =>
  !!seat?.startsAt &&
  !!seat.endsAt &&
  !!planId &&
  seat.planId === planId &&
  periodStartsAt.getTime() < seat.endsAt.getTime() - FOUNDING_END_MARGIN_MS;

/**
 * Takes the lowest free seat for the workspace, or returns its own. Null
 * when every seat is taken. No deadline check: callers decide that.
 */
const takeSeat = async (
  tx: BillingTx,
  workspaceId: string,
  planId: string,
  now: Date,
): Promise<SelectFoundingSeat | null> => {
  // Each pass either inserts, finds its own row, or loses a seat to a
  // concurrent insert that committed; at most `stores` seats can be lost.
  for (let pass = 0; pass <= FOUNDING_OFFER.stores; pass += 1) {
    const taken = new Set(
      (await tx.select({ seat: foundingSeat.seat }).from(foundingSeat)).map(
        (row) => row.seat,
      ),
    );
    let free = 0;
    for (let seat = 1; seat <= FOUNDING_OFFER.stores; seat += 1) {
      if (!taken.has(seat)) {
        free = seat;
        break;
      }
    }
    const own = await foundingSeatOf(tx, workspaceId);
    if (own) return own;
    if (!free) return null;
    const [row] = await tx
      .insert(foundingSeat)
      .values({ seat: free, workspaceId, planId, reservedAt: now })
      .onConflictDoNothing()
      .returning();
    if (row) return row;
  }
  return null;
};

/**
 * Prices a new checkout of `variantId` (a recurring plan variant) for the
 * workspace, inside the checkout transaction. Founding when the workspace's
 * started seat covers a period of that plan starting now, or, while the
 * offer is open, when it reserves (or already reserved) a seat. Returns
 * whether the checkout is founding.
 */
export const reserveFoundingCheckout = async (
  tx: BillingTx,
  workspaceId: string,
  variantId: string,
  now: Date,
  reservationTtlMs: number,
): Promise<boolean> => {
  const planId = planOfVariant(variantId);
  if (!planId) return false;

  // Unpaid reservations whose invoice can no longer be paid free their seat
  // (rows another checkout is releasing are skipped, never waited on).
  const stale = await tx
    .select({ seat: foundingSeat.seat })
    .from(foundingSeat)
    .where(
      and(
        isNull(foundingSeat.startsAt),
        lt(foundingSeat.reservedAt, new Date(now.getTime() - reservationTtlMs)),
      ),
    )
    .for("update", { skipLocked: true });
  if (stale.length) {
    await tx.delete(foundingSeat).where(
      and(
        inArray(
          foundingSeat.seat,
          stale.map((row) => row.seat),
        ),
        isNull(foundingSeat.startsAt),
      ),
    );
  }

  const seat = await foundingSeatOf(tx, workspaceId);
  if (seat?.startsAt) return isFoundingPeriod(seat, planId, now);
  if (!isFoundingOfferOpen(now)) return false;

  if (seat) {
    // Reserved, not paid yet: this checkout is the one the store chose.
    const kept = await tx
      .update(foundingSeat)
      .set({ planId, reservedAt: now })
      .where(
        and(eq(foundingSeat.seat, seat.seat), isNull(foundingSeat.startsAt)),
      )
      .returning({ seat: foundingSeat.seat });
    if (kept.length) return true;
    // Started (or released) since it was read: price it as it is now.
    const current = await foundingSeatOf(tx, workspaceId);
    return isFoundingPeriod(current, planId, now);
  }

  // Only a workspace (a store) holds a seat, never a personal account.
  const [workspace] = await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  if (!workspace) return false;

  const taken = await takeSeat(tx, workspaceId, planId, now);
  return !!taken;
};

/** Binds the workspace's reservation to the checkout that holds it. */
export const bindFoundingReservation = (
  tx: BillingTx,
  workspaceId: string,
  attemptId: string,
) =>
  tx
    .update(foundingSeat)
    .set({ attemptId })
    .where(
      and(
        eq(foundingSeat.workspaceId, workspaceId),
        isNull(foundingSeat.startsAt),
      ),
    );

/**
 * A founding checkout whose invoice could not be created: its reservation
 * is released at once (nothing can pay it).
 */
export const releaseFoundingReservation = (tx: BillingTx, attemptId: string) =>
  tx
    .delete(foundingSeat)
    .where(
      and(eq(foundingSeat.attemptId, attemptId), isNull(foundingSeat.startsAt)),
    );

/**
 * A founding checkout was paid (inside the attempt's lock): the seat starts
 * at `paidAt` and ends at `endsAt`, on the plan paid for. A seat already
 * started keeps its start. A reservation released before this payment
 * arrived (a late capture) takes a free seat again; with none left the
 * period is still granted at the price paid, and renewals are at list
 * price.
 */
export const startFoundingSeat = async (
  tx: BillingTx,
  attempt: SelectPaymentAttempt,
  paidAt: Date,
  endsAt: Date,
) => {
  if (!attempt.founding || attempt.renewsSubscriptionId) return;
  const planId = planOfVariant(attempt.variantId);
  if (!planId) return;

  const start = () =>
    tx
      .update(foundingSeat)
      .set({ planId, attemptId: attempt.id, startsAt: paidAt, endsAt })
      .where(
        and(
          eq(foundingSeat.workspaceId, attempt.referenceId),
          isNull(foundingSeat.startsAt),
        ),
      )
      .returning({ seat: foundingSeat.seat });

  if ((await start()).length) return;
  if (await foundingSeatOf(tx, attempt.referenceId)) return; // started
  if (!(await takeSeat(tx, attempt.referenceId, planId, paidAt))) {
    logger.error(
      `[moyasar] founding checkout ${attempt.id} paid with no seat left; period granted at the price paid, renewals at list price`,
    );
    return;
  }
  await start();
};

/**
 * The payment that started the seat was fully refunded or voided: the
 * workspace did not pay, so the seat goes back to the 50, unless another
 * founding payment of the workspace is still kept.
 */
export const releaseRefundedFoundingSeat = async (
  tx: BillingTx,
  attempt: SelectPaymentAttempt,
) => {
  if (!attempt.founding || attempt.renewsSubscriptionId) return;
  const seat = await foundingSeatOf(tx, attempt.referenceId);
  if (!seat?.startsAt || seat.attemptId !== attempt.id) return;
  const [kept] = await tx
    .select({ id: paymentAttempt.id })
    .from(paymentAttempt)
    .where(
      and(
        eq(paymentAttempt.provider, BillingProvider.MOYASAR),
        eq(paymentAttempt.referenceId, attempt.referenceId),
        eq(paymentAttempt.founding, true),
        inArray(paymentAttempt.status, [...SETTLED_STATUSES]),
        ne(paymentAttempt.id, attempt.id),
      ),
    )
    .limit(1);
  if (kept) return;
  await tx.delete(foundingSeat).where(eq(foundingSeat.seat, seat.seat));
  logger.info(
    `[moyasar] founding seat ${seat.seat} released: payment of ${attempt.id} refunded`,
  );
};
