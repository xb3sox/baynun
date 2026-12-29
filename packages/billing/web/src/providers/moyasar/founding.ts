import {
  FOUNDING_OFFER,
  findPlanByVariantId,
  isFoundingOfferOpen,
} from "@workspace/billing";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "@workspace/db";
import {
  foundingSeat,
  organization,
  paymentAttempt,
  storeIdentity,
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
 * Founding-50 at checkout (#689). The first `FOUNDING_OFFER.stores` stores
 * to pay for a plan before `FOUNDING_OFFER.signBefore` (Riyadh midnight)
 * pay `foundingPrice()` on that plan for `FOUNDING_OFFER.months` months
 * from their first founding payment, monthly or yearly.
 *
 * Race safety comes from the table, like `trial_redemption` (#669): the
 * seat number is the primary key (bounded 1..50 by a check), so of two
 * checkouts inserting the last free seat one inserts and the other's
 * `on conflict do nothing` returns nothing; it then reads again and finds
 * every seat taken. One row per workspace and per store identity (both
 * unique).
 *
 * A seat needs a store identity the workspace proved (`store_identity`:
 * an OAuth-connected Salla or Zid store, or a live WhatsApp number Meta
 * confirmed); without one the checkout is at list price. A business that
 * proved one of its identities in another workspace holding a seat does
 * not get a second one: the claim takes a transaction lock per identity,
 * so two workspaces sharing one cannot both pass the check.
 *
 * A checkout only reserves a seat (`startsAt` null), once: a repeat
 * checkout never extends it, and its invoice is payable only until the
 * reservation's. An unpaid reservation is released once that invoice can
 * no longer be paid, so abandoned checkouts do not hold seats; the
 * workspace then queues again. The first paid founding checkout starts the
 * seat. A full refund or void of the payment it rests on, with no other
 * founding payment kept, releases it again.
 */

/*
 * Staff can also grant a seat by hand (#1033), with no store identity asked
 * for. A grant is the same row, so it counts against the 50 at once and
 * paying uses no second seat. It is a reservation held with no end
 * (`reservedAt` = `GRANT_HELD_AT`): an abandoned or failed checkout does not
 * release it, and each checkout gets a full invoice deadline. It ends when
 * it is paid (then it is a started seat like any other), taken back, or the
 * workspace is deleted.
 */

/** `reservedAt` of a granted seat not paid yet: it never goes stale. */
const GRANT_HELD_AT = new Date("9999-12-31T00:00:00.000Z");

/** `planId` of a granted seat until a checkout picks the plan. */
const PLAN_NOT_CHOSEN = "none";

/** Granted by staff and not paid yet. */
export const isGrantedSeat = (seat: SelectFoundingSeat) =>
  !seat.startsAt && seat.reservedAt.getTime() >= GRANT_HELD_AT.getTime();

/** How long a checkout, and so its reservation, can be paid. */
export const RESERVATION_TTL_MS = 24 * 60 * 60 * 1000;

/** A reservation outlives its invoice by this (a late webhook). */
export const FOUNDING_RESERVATION_GRACE_MS = 60 * 60 * 1000;

/** A reservation with less invoice time left than this is not reused. */
export const FOUNDING_MIN_PAYABLE_MS = 15 * 60 * 1000;

/**
 * A period may end this long after the window and stay founding. Month
 * ends are clamped (Jan 31 -> Feb 28 -> Mar 28), so the 24th monthly
 * period can end a few days off `startsAt + 24 months`; a 25th month (or a
 * year reaching past the window) ends weeks later and is at list price.
 */
export const FOUNDING_END_MARGIN_MS = 7 * 24 * 60 * 60 * 1000;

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
 * Whether a started seat prices a period of `planId` ending at
 * `periodEndsAt`: the same plan, and the whole period inside the 24 months
 * (`FOUNDING_END_MARGIN_MS` allowed for month-end clamping). Strict: a
 * period reaching past the window is at list price, never prorated; a
 * year bought or renewed late in the window included.
 */
export const isFoundingPeriod = (
  seat: SelectFoundingSeat | null,
  planId: string | null,
  periodEndsAt: Date,
) =>
  !!seat?.startsAt &&
  !!seat.endsAt &&
  !!planId &&
  seat.planId === planId &&
  periodEndsAt.getTime() <= seat.endsAt.getTime() + FOUNDING_END_MARGIN_MS;

interface StoreClaim {
  /** The identity a seat is claimed with; null when none is proven. */
  identityHash: string | null;
  /** One of the store's identities is behind another workspace's seat. */
  isHeld: boolean;
}

/** The store identities the workspace proved, in one order for all. */
const provenIdentities = async (tx: BillingTx, workspaceId: string) =>
  (
    await tx
      .select({ hash: storeIdentity.identityHash })
      .from(storeIdentity)
      .where(eq(storeIdentity.workspaceId, workspaceId))
      .orderBy(asc(storeIdentity.identityHash))
  ).map((row) => row.hash);

const identityLock = (hash: string) =>
  sql`hashtextextended(${`founding:${hash}`}, 0)`;

/**
 * The store identity a new seat is claimed with, and whether the store
 * already holds a seat elsewhere. `lock` locks each identity (sorted, so two
 * claims cannot deadlock) until the transaction ends.
 */
const readStoreClaim = async (
  tx: BillingTx,
  workspaceId: string,
  { lock }: { lock: boolean },
): Promise<StoreClaim> => {
  const hashes = await provenIdentities(tx, workspaceId);
  if (!hashes.length) return { identityHash: null, isHeld: false };
  for (const hash of lock ? hashes : []) {
    await tx.execute(sql`select pg_advisory_xact_lock(${identityLock(hash)})`);
  }
  const [held] = await tx
    .select({ seat: foundingSeat.seat })
    .from(foundingSeat)
    .where(
      and(
        or(
          isNull(foundingSeat.workspaceId),
          ne(foundingSeat.workspaceId, workspaceId),
        ),
        or(
          inArray(foundingSeat.identityHash, hashes),
          inArray(
            foundingSeat.workspaceId,
            tx
              .select({ id: storeIdentity.workspaceId })
              .from(storeIdentity)
              .where(inArray(storeIdentity.identityHash, hashes)),
          ),
        ),
      ),
    )
    .limit(1);
  return { identityHash: hashes[0] ?? null, isHeld: !!held };
};

/**
 * Writes a proven identity on the workspace's seat if it has none: one
 * granted before the store connected (#1033). It keeps the store from a
 * second seat after the workspace is deleted. Never fails or holds up the
 * payment or connect it runs in: an identity on another seat is logged and
 * skipped, and it waits for no lock, so a payment and a connect at the very
 * same moment can leave the seat without one.
 */
export const fillSeatIdentity = async (tx: BillingTx, workspaceId: string) => {
  const [seat] = await tx
    .select({ seat: foundingSeat.seat })
    .from(foundingSeat)
    .where(
      and(
        eq(foundingSeat.workspaceId, workspaceId),
        isNull(foundingSeat.identityHash),
      ),
    )
    .for("update", { skipLocked: true });
  if (!seat) return;
  for (const hash of await provenIdentities(tx, workspaceId)) {
    // Every writer of `identity_hash` holds this lock, so the check below
    // stays true until commit and the unique index cannot refuse the write.
    const [lock] = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(${identityLock(hash)}) as locked`,
    );
    if (!lock?.locked) continue;
    const [other] = await tx
      .select({ seat: foundingSeat.seat })
      .from(foundingSeat)
      .where(eq(foundingSeat.identityHash, hash));
    if (other) {
      logger.warn(
        `founding seats ${seat.seat} and ${other.seat} belong to one store`,
      );
      continue;
    }
    await tx
      .update(foundingSeat)
      .set({ identityHash: hash })
      .where(eq(foundingSeat.seat, seat.seat));
    return;
  }
};

/**
 * Takes the lowest free seat for the workspace, or returns its own. Null
 * when every seat is taken, the workspace proved no store identity, or the
 * store already holds a seat. No deadline check: callers decide that.
 */
export const takeSeat = async (
  tx: BillingTx,
  workspaceId: string,
  planId: string,
  now: Date,
): Promise<SelectFoundingSeat | null> => {
  const own = await foundingSeatOf(tx, workspaceId);
  if (own) return own;
  const { identityHash, isHeld } = await readStoreClaim(tx, workspaceId, {
    lock: true,
  });
  if (!identityHash || isHeld) return null;
  return insertSeat(tx, {
    workspaceId,
    identityHash,
    planId,
    reservedAt: now,
  });
};

/** Inserts the lowest free seat, or returns the workspace's own; null: full. */
const insertSeat = async (
  tx: BillingTx,
  values: {
    workspaceId: string;
    identityHash: string | null;
    planId: string;
    reservedAt: Date;
  },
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
    if (!free) return null;
    const [row] = await tx
      .insert(foundingSeat)
      .values({ seat: free, ...values })
      .onConflictDoNothing()
      .returning();
    if (row) return row;
    const mine = await foundingSeatOf(tx, values.workspaceId);
    if (mine) return mine;
  }
  return null;
};

/**
 * Unpaid seats nobody can pay for any more: a reservation whose invoice has
 * expired, or a seat whose workspace was deleted.
 */
const isReleasable = (now: Date, invoiceTtlMs: number) =>
  and(
    isNull(foundingSeat.startsAt),
    or(
      isNull(foundingSeat.workspaceId),
      lt(
        foundingSeat.reservedAt,
        new Date(now.getTime() - invoiceTtlMs - FOUNDING_RESERVATION_GRACE_MS),
      ),
    ),
  );

/**
 * Frees the releasable seats (rows another transaction is changing are
 * skipped, never waited on).
 */
const releaseStaleSeats = async (
  tx: BillingTx,
  now: Date,
  invoiceTtlMs: number,
) => {
  const stale = await tx
    .select({ seat: foundingSeat.seat })
    .from(foundingSeat)
    .where(isReleasable(now, invoiceTtlMs))
    .for("update", { skipLocked: true });
  if (!stale.length) return;
  await tx.delete(foundingSeat).where(
    and(
      inArray(
        foundingSeat.seat,
        stale.map((row) => row.seat),
      ),
      isNull(foundingSeat.startsAt),
    ),
  );
};

/** Until when a checkout opened now on this unpaid seat can be paid. */
const payableUntilOf = (
  seat: SelectFoundingSeat,
  now: Date,
  invoiceTtlMs: number,
) =>
  new Date(
    (isGrantedSeat(seat) ? now : seat.reservedAt).getTime() + invoiceTtlMs,
  );

/** How a new checkout is priced. */
export interface FoundingQuote {
  isFounding: boolean;
  /**
   * When a founding checkout's invoice must stop taking payment: the
   * reservation's own invoice deadline (never extended). Null: the
   * checkout's usual one.
   */
  payableUntil: Date | null;
}

/**
 * Prices a new checkout of `variantId` (a recurring plan variant) for the
 * workspace, inside the checkout transaction. Founding when the workspace's
 * started seat covers the whole period of that plan bought now
 * (`periodEndsAt`), or, while the offer is open, when it reserves a seat
 * or still holds an unexpired reservation.
 */
export const reserveFoundingCheckout = async (
  tx: BillingTx,
  workspaceId: string,
  variantId: string,
  {
    now,
    periodEndsAt,
    invoiceTtlMs,
  }: {
    now: Date;
    periodEndsAt: Date;
    invoiceTtlMs: number;
  },
): Promise<FoundingQuote> => {
  const listPrice = { isFounding: false, payableUntil: null };
  const planId = planOfVariant(variantId);
  if (!planId) return listPrice;

  await releaseStaleSeats(tx, now, invoiceTtlMs);

  const seat = await foundingSeatOf(tx, workspaceId);
  if (seat?.startsAt) {
    return {
      isFounding: isFoundingPeriod(seat, planId, periodEndsAt),
      payableUntil: null,
    };
  }
  if (!isFoundingOfferOpen(now)) return listPrice;

  if (seat) {
    // Reserved, not paid yet: the store may pick another plan, but the
    // reservation keeps its first time, and this invoice its deadline.
    const payableUntil = payableUntilOf(seat, now, invoiceTtlMs);
    if (payableUntil.getTime() - now.getTime() < FOUNDING_MIN_PAYABLE_MS) {
      return listPrice;
    }
    const kept = await tx
      .update(foundingSeat)
      .set({ planId })
      .where(
        and(eq(foundingSeat.seat, seat.seat), isNull(foundingSeat.startsAt)),
      )
      .returning({ seat: foundingSeat.seat });
    if (kept.length) return { isFounding: true, payableUntil };
    // Started (or released) since it was read: price it as it is now.
    return {
      isFounding: isFoundingPeriod(
        await foundingSeatOf(tx, workspaceId),
        planId,
        periodEndsAt,
      ),
      payableUntil: null,
    };
  }

  // Only a workspace (a store) holds a seat, never a personal account.
  const [workspace] = await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  if (!workspace) return listPrice;

  const taken = await takeSeat(tx, workspaceId, planId, now);
  if (!taken || taken.startsAt) return listPrice;
  return {
    isFounding: true,
    payableUntil: new Date(taken.reservedAt.getTime() + invoiceTtlMs),
  };
};

/** The workspace's seat, locked until the transaction ends; null: none. */
export const holdFoundingSeat = async (tx: BillingTx, workspaceId: string) => {
  const [seat] = await tx
    .select()
    .from(foundingSeat)
    .where(eq(foundingSeat.workspaceId, workspaceId))
    .for("update");
  return seat ?? null;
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
 * Frees the seat a checkout just reserved but no checkout holds: its session
 * was refused and closed (#1033). A granted or started seat, and one bound to
 * a checkout, stay. Another checkout of the workspace still opening on it
 * finds the seat gone when it binds, and is refused.
 */
export const releaseUnboundReservation = (tx: BillingTx, workspaceId: string) =>
  tx
    .delete(foundingSeat)
    .where(
      and(
        eq(foundingSeat.workspaceId, workspaceId),
        isNull(foundingSeat.startsAt),
        isNull(foundingSeat.attemptId),
        lt(foundingSeat.reservedAt, GRANT_HELD_AT),
      ),
    );

/**
 * A founding checkout whose invoice could not be created. Its reservation
 * moves to another founding checkout of the workspace whose invoice can
 * still be paid, or, with none, is released (nothing can pay it).
 */
export const releaseFoundingReservation = async (
  tx: BillingTx,
  attempt: SelectPaymentAttempt,
  invoiceTtlMs: number,
  now: Date = new Date(),
) => {
  if (!attempt.founding || attempt.renewsSubscriptionId) return;
  const [other] = await tx
    .select({ id: paymentAttempt.id })
    .from(paymentAttempt)
    .where(
      and(
        eq(paymentAttempt.provider, BillingProvider.MOYASAR),
        eq(paymentAttempt.referenceId, attempt.referenceId),
        eq(paymentAttempt.founding, true),
        isNull(paymentAttempt.renewsSubscriptionId),
        ne(paymentAttempt.id, attempt.id),
        isNotNull(paymentAttempt.providerInvoiceId),
        inArray(paymentAttempt.status, ["pending", "failed", "rejected"]),
        gt(paymentAttempt.createdAt, new Date(now.getTime() - invoiceTtlMs)),
      ),
    )
    .orderBy(desc(paymentAttempt.createdAt))
    .limit(1);
  const reserved = and(
    eq(foundingSeat.attemptId, attempt.id),
    isNull(foundingSeat.startsAt),
  );
  if (other) {
    await tx.update(foundingSeat).set({ attemptId: other.id }).where(reserved);
    return;
  }
  // A granted seat stays: only staff take it back.
  await tx
    .delete(foundingSeat)
    .where(and(reserved, lt(foundingSeat.reservedAt, GRANT_HELD_AT)));
};

/**
 * A founding checkout was paid (inside the attempt's lock): the seat starts
 * at `paidAt` and ends at `endsAt`, on the plan paid for. A seat already
 * started keeps its start. A reservation released before this payment
 * arrived (a late capture) takes a free seat again; with none left (or no
 * claimable store identity) the period is still granted at the price
 * paid, and renewals are at list price.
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

  if ((await start()).length) {
    await fillSeatIdentity(tx, attempt.referenceId);
    return;
  }
  if (await foundingSeatOf(tx, attempt.referenceId)) return; // started
  if (!(await takeSeat(tx, attempt.referenceId, planId, paidAt))) {
    logger.error(
      `[moyasar] founding checkout ${attempt.id} paid with no seat to take; period granted at the price paid, renewals at list price`,
    );
    return;
  }
  await start();
};

/**
 * The payment a seat rests on was fully refunded or voided. Found by the
 * payment, so it works after the workspace was deleted. Another founding
 * payment of the workspace still kept takes its place (so refunding that
 * one later frees the seat too); with none, the store did not pay and the
 * seat goes back to the 50. Returns whether the seat was released.
 */
export const releaseRefundedFoundingSeat = async (
  tx: BillingTx,
  attempt: SelectPaymentAttempt,
): Promise<boolean> => {
  if (!attempt.founding) return false;
  const [seat] = await tx
    .select()
    .from(foundingSeat)
    .where(
      and(
        eq(foundingSeat.attemptId, attempt.id),
        isNotNull(foundingSeat.startsAt),
      ),
    )
    .limit(1);
  if (!seat) return false;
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
    .orderBy(asc(paymentAttempt.createdAt))
    .limit(1);
  if (kept) {
    await tx
      .update(foundingSeat)
      .set({ attemptId: kept.id })
      .where(eq(foundingSeat.seat, seat.seat));
    return false;
  }
  await tx.delete(foundingSeat).where(eq(foundingSeat.seat, seat.seat));
  logger.info(
    `[moyasar] founding seat ${seat.seat} released: payment of ${attempt.id} refunded`,
  );
  return true;
};

/** Why a workspace is, or is not, offered the founding price. */
export type FoundingReason =
  /** Staff granted it a seat, not paid yet. */
  | "granted"
  /** It holds, or can claim, a seat by its proven store identity. */
  | "eligible"
  /** Its seat is paid: only periods of its plan inside the window count. */
  | "used"
  /** Seats are left, but it has none. */
  | "none"
  /** All seats are taken. */
  | "full"
  /** The offer has ended. */
  | "closed";

export interface FoundingPreview {
  reason: FoundingReason;
  /** The workspace's seat, unless a checkout would release it first. */
  seat: SelectFoundingSeat | null;
}

const countTakenSeats = async (
  tx: Pick<BillingTx, "$count">,
  now: Date,
  invoiceTtlMs: number,
) => {
  const [all, releasable] = [
    await tx.$count(foundingSeat),
    await tx.$count(foundingSeat, isReleasable(now, invoiceTtlMs)),
  ];
  return all - releasable;
};

/**
 * What `reserveFoundingCheckout` would decide for the workspace now, without
 * reserving, releasing or locking anything.
 */
export const previewFounding = async (
  tx: BillingTx,
  workspaceId: string,
  { now, invoiceTtlMs }: { now: Date; invoiceTtlMs: number },
): Promise<FoundingPreview> => {
  const [seat = null] = await tx
    .select()
    .from(foundingSeat)
    .where(
      and(
        eq(foundingSeat.workspaceId, workspaceId),
        // Written as "started or not stale": NOT over a null is null.
        or(
          isNotNull(foundingSeat.startsAt),
          gte(
            foundingSeat.reservedAt,
            new Date(
              now.getTime() - invoiceTtlMs - FOUNDING_RESERVATION_GRACE_MS,
            ),
          ),
        ),
      ),
    )
    .limit(1);
  if (seat?.startsAt) return { reason: "used", seat };
  if (!isFoundingOfferOpen(now)) return { reason: "closed", seat };
  if (seat) {
    if (isGrantedSeat(seat)) return { reason: "granted", seat };
    const left =
      payableUntilOf(seat, now, invoiceTtlMs).getTime() - now.getTime();
    return {
      reason: left < FOUNDING_MIN_PAYABLE_MS ? "none" : "eligible",
      seat,
    };
  }
  if ((await countTakenSeats(tx, now, invoiceTtlMs)) >= FOUNDING_OFFER.stores) {
    return { reason: "full", seat };
  }
  const { identityHash, isHeld } = await readStoreClaim(tx, workspaceId, {
    lock: false,
  });
  return { reason: identityHash && !isHeld ? "eligible" : "none", seat };
};

/** Staff grant (#1033): what happened. */
export type GrantSeatResult =
  | "granted"
  /** It already has one: nothing changed. */
  | "already_granted"
  /** Its seat is paid and running. */
  | "used"
  | "closed"
  /** The same store holds a seat in another workspace. */
  | "store_has_seat"
  | "full";

/**
 * Grants the workspace a seat, inside the caller's transaction. The table
 * bounds it like a checkout does (see the top of this file), so grants and
 * checkouts racing for the last seat never give a 51st. The workspace's own
 * unpaid reservation becomes the grant.
 */
export const grantSeat = async (
  tx: BillingTx,
  workspaceId: string,
  now: Date,
): Promise<GrantSeatResult> => {
  const known = await foundingSeatOf(tx, workspaceId);
  if (known?.startsAt) return "used";
  if (known && isGrantedSeat(known)) return "already_granted";
  if (!isFoundingOfferOpen(now)) return "closed";
  await releaseStaleSeats(tx, now, RESERVATION_TTL_MS);
  const { identityHash, isHeld } = await readStoreClaim(tx, workspaceId, {
    lock: true,
  });
  if (isHeld) return "store_has_seat";
  const seat = await insertSeat(tx, {
    workspaceId,
    identityHash,
    planId: PLAN_NOT_CHOSEN,
    reservedAt: GRANT_HELD_AT,
  });
  if (!seat) return "full";
  if (isGrantedSeat(seat)) return "granted";
  // Its own checkout reserved this seat: hold it as a grant from now on.
  const held = await tx
    .update(foundingSeat)
    .set({ reservedAt: GRANT_HELD_AT })
    .where(and(eq(foundingSeat.seat, seat.seat), isNull(foundingSeat.startsAt)))
    .returning({ seat: foundingSeat.seat });
  return held.length ? "granted" : "used";
};

/**
 * Takes back a grant that is not paid yet. Holds the row until the caller's
 * transaction ends: a payment starting the seat waits, then finds the seat
 * gone, or still there if the caller rolled back.
 */
export const withdrawSeat = async (
  tx: BillingTx,
  workspaceId: string,
): Promise<"withdrawn" | "used" | "not_granted"> => {
  const [gone] = await tx
    .delete(foundingSeat)
    .where(
      and(
        eq(foundingSeat.workspaceId, workspaceId),
        isNull(foundingSeat.startsAt),
        gte(foundingSeat.reservedAt, GRANT_HELD_AT),
      ),
    )
    .returning({ seat: foundingSeat.seat });
  if (gone) return "withdrawn";
  const seat = await foundingSeatOf(tx, workspaceId);
  return seat?.startsAt ? "used" : "not_granted";
};

export interface FoundingSeatStatus {
  /** Staff granted a seat that is not paid yet. */
  isGranted: boolean;
  /** The seat is paid. */
  isUsed: boolean;
  /** Its own checkout holds a seat for now, with no grant. */
  isReserved: boolean;
  /** The plan and end of the founding price; null until paid. */
  planId: string | null;
  endsAt: Date | null;
  /** Seats taken of `limit`, by a grant, an open checkout or a payment. */
  taken: number;
  limit: number;
  /** New seats can still be given. */
  isOpen: boolean;
}

/** The workspace's seat and the seats left, for the admin page. */
export const foundingSeatStatus = async (
  tx: BillingTx,
  workspaceId: string,
  now: Date,
): Promise<FoundingSeatStatus> => {
  const { seat } = await previewFounding(tx, workspaceId, {
    now,
    invoiceTtlMs: RESERVATION_TTL_MS,
  });
  const isUsed = !!seat?.startsAt;
  const isGranted = !!seat && isGrantedSeat(seat);
  return {
    isGranted,
    isUsed,
    isReserved: !!seat && !isUsed && !isGranted,
    planId: isUsed ? seat.planId : null,
    endsAt: isUsed ? seat.endsAt : null,
    taken: await countTakenSeats(tx, now, RESERVATION_TTL_MS),
    limit: FOUNDING_OFFER.stores,
    isOpen: isFoundingOfferOpen(now),
  };
};
