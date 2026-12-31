/**
 * Issue #1081: the admin revenue and margin numbers count a Founding-50 store
 * at the price it pays: list before its seat starts, founding inside the
 * window and its 7-day allowance, list again after it, and list for a plan
 * bought again on Stripe.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { foundingPrice } from "@workspace/billing";
import { eq, inArray } from "@workspace/db";
import {
  customer,
  foundingSeat,
  organization,
  paymentAttempt,
  subscription,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  monthlyRevenue,
  monthlyRevenueSar,
  paidVariant,
  pricedVariant,
} from "../modules/admin/funnel/mrr";
import { getRevenue } from "../modules/admin/funnel/queries";
import { marginConfigFromEnv, minorToUsd } from "../modules/admin/margins/calc";
import { getMarginReport } from "../modules/admin/margins/queries";
import {
  FOUNDING_LOCK_TIMEOUT_MS,
  lockFoundingSeats,
} from "./founding-seat-lock";

/** Every interval and currency a plan sells in. */
const VARIANTS = [
  "starter-month-sar",
  "starter-year-sar",
  "starter-month-usd",
  "starter-year-usd",
];

const RUN_ID = crypto.randomUUID().slice(0, 8);
/** A past year no other suite uses, so the reports are this run's alone. */
const YEAR = 1801 + Math.floor(Math.random() * 90);
const at = (month: number, day = 1, year = YEAR) =>
  new Date(Date.UTC(year, month - 1, day));
const before = (moment: Date) => new Date(moment.getTime() - 1);

const listCost = (variantId: string) => pricedVariant(variantId)!.cost;
const foundingCost = (variantId: string) => foundingPrice(listCost(variantId));

const START = at(3);
const END = at(3, 1, YEAR + 2);
/** The window plus the 7 days a last period may end late. */
const LIST_AGAIN = at(3, 8, YEAR + 2);
const seat = {
  planId: "starter",
  startsAt: START,
  endsAt: END,
} as typeof foundingSeat.$inferSelect;

describe.each(VARIANTS)("paidVariant %s (#1081)", (variantId) => {
  const costAt = (
    moment: Date,
    {
      periodEndsAt = at(5),
      store = "stripe",
      held = seat,
      createdAt = START,
    } = {},
  ) =>
    paidVariant(
      variantId,
      { seat: held, createdAt, periodEndsAt, store },
      moment,
    )?.cost;

  it("is founding from the start moment to the end of the allowance", () => {
    expect(costAt(before(START))).toBe(listCost(variantId));
    expect(costAt(START)).toBe(foundingCost(variantId));
    expect(costAt(before(LIST_AGAIN))).toBe(foundingCost(variantId));
    expect(costAt(LIST_AGAIN)).toBe(listCost(variantId));
  });

  it("keeps a month-end period the billing rule still calls founding", () => {
    const periodEndsAt = at(3, 4, YEAR + 2);
    expect(costAt(END, { periodEndsAt })).toBe(foundingCost(variantId));
    expect(costAt(before(periodEndsAt), { periodEndsAt })).toBe(
      foundingCost(variantId),
    );
    expect(costAt(LIST_AGAIN, { periodEndsAt })).toBe(listCost(variantId));
  });

  it("does not change a past day when the subscription renews", () => {
    const moment = at(3, 3, YEAR + 2);
    for (const periodEndsAt of [
      at(3, 4, YEAR + 2),
      at(4, 4, YEAR + 2),
      at(3, 4, YEAR + 3),
    ]) {
      expect(costAt(moment, { periodEndsAt })).toBe(foundingCost(variantId));
    }
  });

  it("splits a period past the window on Stripe, not on Moyasar", () => {
    const periodEndsAt = at(9, 1, YEAR + 2);
    const moment = at(2, 1, YEAR + 2);
    expect(costAt(moment, { periodEndsAt })).toBe(foundingCost(variantId));
    expect(costAt(moment, { periodEndsAt, store: "moyasar" })).toBe(
      listCost(variantId),
    );
  });

  it("is list for a Stripe subscription made after the seat started", () => {
    const resubscribed = { createdAt: at(4), periodEndsAt: at(6) };
    expect(costAt(at(5), resubscribed)).toBe(listCost(variantId));
    // Moyasar has a row per period and prices each renewal by the seat.
    expect(costAt(at(5), { ...resubscribed, store: "moyasar" })).toBe(
      foundingCost(variantId),
    );
  });

  it("stays founding while a checkout opened before the seat can be paid", () => {
    const day = 24 * 60 * 60 * 1000;
    const madeAt = (ms: number) =>
      costAt(at(4), { createdAt: new Date(START.getTime() + ms) });
    expect(madeAt(day)).toBe(foundingCost(variantId));
    expect(madeAt(day + 1)).toBe(listCost(variantId));
  });

  it("is list after a change of plan, unpaid or without a seat", () => {
    for (const held of [
      { ...seat, planId: "growth" },
      { ...seat, startsAt: null, endsAt: null },
      null,
    ]) {
      expect(costAt(at(4), { held: held as typeof seat })).toBe(
        listCost(variantId),
      );
    }
  });
});

const subscribe = (
  customerId: string,
  values: {
    variantId: string;
    status: "active" | "canceled";
    from: Date;
    to: Date;
    trialEndsAt?: Date;
  },
) =>
  db.insert(subscription).values({
    customerId,
    externalId: `sub-${crypto.randomUUID()}`,
    variantId: values.variantId,
    status: values.status,
    store: "stripe",
    periodStartsAt: values.from,
    periodEndsAt: values.to,
    createdAt: values.from,
    trialEndsAt: values.trialEndsAt,
  });

describe("admin numbers for founding stores (#1081)", () => {
  const workspaceIds: string[] = [];
  let unlock: () => Promise<void>;
  let seats = 0;

  const createStore = async (label: string) => {
    const id = `founding-${label}-${RUN_ID}`;
    workspaceIds.push(id);
    await db
      .insert(organization)
      .values({ id, name: id, slug: id, createdAt: at(1) });
    const [buyer] = await db
      .insert(customer)
      .values({
        referenceId: id,
        externalId: `cus-${id}`,
        provider: "stripe",
      })
      .returning({ id: customer.id });
    return { id, customerId: buyer!.id };
  };
  const giveSeat = (workspaceId: string, startsAt: Date, endsAt: Date) =>
    db.insert(foundingSeat).values({
      seat: ++seats,
      workspaceId,
      planId: "starter",
      reservedAt: startsAt,
      startsAt,
      endsAt,
    });

  beforeAll(async () => {
    unlock = await lockFoundingSeats();
    await db.delete(foundingSeat);
  }, FOUNDING_LOCK_TIMEOUT_MS);

  afterAll(async () => {
    await db.delete(foundingSeat);
    await unlock();
    await db
      .delete(paymentAttempt)
      .where(inArray(paymentAttempt.referenceId, workspaceIds));
    await db
      .delete(customer)
      .where(inArray(customer.referenceId, workspaceIds));
    await db.delete(organization).where(inArray(organization.id, workspaceIds));
  });

  const { sarPerUsd } = marginConfigFromEnv();
  const revenue = async (workspaceId: string, month: number) =>
    (await getMarginReport(`${YEAR}-0${month}`)).rows.find(
      (row) => row.workspaceId === workspaceId,
    )?.revenueUsd ?? 0;
  /** A full month of `variantId` at `cost`, in USD. */
  const monthUsd = (variantId: string, cost: number) => {
    const priced = pricedVariant(variantId)!;
    return minorToUsd(
      monthlyRevenue({ ...priced, cost }),
      priced.currency,
      sarPerUsd,
    )!;
  };

  it.each(VARIANTS)(
    "margin report: %s paid at list before its seat stays at list",
    async (variantId) => {
      const store = await createStore(`margin-${variantId}`);
      // Paid list in January and February, cancelled, back on 16 April.
      await subscribe(store.customerId, {
        variantId,
        status: "canceled",
        from: at(1),
        to: at(3),
      });
      await subscribe(store.customerId, {
        variantId,
        status: "active",
        from: at(4),
        to: at(7),
      });
      await giveSeat(store.id, at(4, 16), at(6));

      const list = monthUsd(variantId, listCost(variantId));
      const founding = monthUsd(variantId, foundingCost(variantId));
      expect(await revenue(store.id, 1)).toBeCloseTo(list, 1);
      // April: 15 days before the seat, 15 inside it.
      expect(await revenue(store.id, 4)).toBeCloseTo((list + founding) / 2, 1);
      expect(await revenue(store.id, 5)).toBeCloseTo(founding, 1);
      // June: the window has ended; its 7-day allowance, then 23 days at list.
      expect(await revenue(store.id, 6)).toBeCloseTo(
        (7 * founding + 23 * list) / 30,
        1,
      );
    },
  );

  it.each(VARIANTS)(
    "margin report: %s bought again in the window is at list",
    async (variantId) => {
      const store = await createStore(`margin-again-${variantId}`);
      await subscribe(store.customerId, {
        variantId,
        status: "canceled",
        from: at(1),
        to: at(3),
      });
      await giveSeat(store.id, at(1), at(1, 1, YEAR + 2));
      await subscribe(store.customerId, {
        variantId,
        status: "active",
        from: at(4),
        to: at(7),
      });

      expect(await revenue(store.id, 2)).toBeCloseTo(
        monthUsd(variantId, foundingCost(variantId)),
        1,
      );
      expect(await revenue(store.id, 3)).toBe(0);
      expect(await revenue(store.id, 5)).toBeCloseTo(
        monthUsd(variantId, listCost(variantId)),
        1,
      );
    },
  );

  it.each(VARIANTS)(
    "margin report: %s keeps a past month's figure after renewals",
    async (variantId) => {
      const store = await createStore(`margin-renewed-${variantId}`);
      await subscribe(store.customerId, {
        variantId,
        status: "active",
        from: at(1),
        to: at(6, 2),
      });
      // The window ends five days before the period does.
      await giveSeat(store.id, at(1), at(5, 28));

      const founding = monthUsd(variantId, foundingCost(variantId));
      const may = await revenue(store.id, 5);
      expect(may).toBeCloseTo(founding, 1);
      // A renewal overwrites the period on the same row.
      for (const [from, to] of [
        [at(6, 2), at(7, 2)],
        [at(7, 2), at(8, 2)],
        [at(8, 2), at(8, 2, YEAR + 1)],
      ] as const) {
        await db
          .update(subscription)
          .set({ periodStartsAt: from, periodEndsAt: to })
          .where(eq(subscription.customerId, store.customerId));
        expect(await revenue(store.id, 5)).toBe(may);
      }
    },
  );

  it.each(VARIANTS)(
    "margin report: %s keeps a past month's figure once its refund frees the seat",
    async (variantId) => {
      /** Paid from January, the period from February refunded and cancelled. */
      const refundedStore = async (label: string, isFounding: boolean) => {
        const store = await createStore(`${label}-${variantId}`);
        await subscribe(store.customerId, {
          variantId,
          status: "canceled",
          from: at(1),
          to: at(2, 10),
        });
        const [row] = await db
          .update(subscription)
          .set({ periodStartsAt: at(2) })
          .where(eq(subscription.customerId, store.customerId))
          .returning({ id: subscription.id });
        const amount = (isFounding ? foundingCost : listCost)(variantId);
        await db.insert(paymentAttempt).values({
          provider: "stripe",
          referenceId: store.id,
          variantId,
          amount,
          refundedAmount: amount,
          currency: pricedVariant(variantId)!.currency.toUpperCase(),
          status: "refunded",
          subscriptionId: row!.id,
          founding: isFounding,
        });
        return store;
      };
      const store = await refundedStore("margin-refunded", true);
      const founding = monthUsd(variantId, foundingCost(variantId));

      await giveSeat(store.id, at(1), at(1, 1, YEAR + 2));
      const january = await revenue(store.id, 1);
      expect(january).toBeCloseTo(founding, 1);
      expect(await revenue(store.id, 2)).toBe(0);
      // The full refund frees the seat; the store may then take a new one.
      await db
        .delete(foundingSeat)
        .where(eq(foundingSeat.workspaceId, store.id));
      expect(await revenue(store.id, 1)).toBe(january);
      expect(await revenue(store.id, 2)).toBe(0);
      await giveSeat(store.id, at(6), at(6, 1, YEAR + 2));
      expect(await revenue(store.id, 1)).toBe(january);

      const listStore = await refundedStore("margin-refunded-list", false);
      expect(await revenue(listStore.id, 1)).toBeCloseTo(
        monthUsd(variantId, listCost(variantId)),
        1,
      );
    },
  );

  it("margin report: a trial does not hide when a subscription was made", async () => {
    const variantId = VARIANTS[0]!;
    const store = await createStore("margin-trial");
    await subscribe(store.customerId, {
      variantId,
      status: "active",
      from: at(1),
      to: at(7),
      trialEndsAt: at(2),
    });
    await giveSeat(store.id, at(1), at(1, 1, YEAR + 2));
    expect(await revenue(store.id, 5)).toBeCloseTo(
      monthUsd(variantId, foundingCost(variantId)),
      1,
    );
  });

  it.each(VARIANTS)("funnel MRR: %s bought again", async (variantId) => {
    const now = new Date();
    const days = (n: number) => new Date(now.getTime() + n * 86_400_000);
    const store = await createStore(`funnel-again-${variantId}`);
    await subscribe(store.customerId, {
      variantId,
      status: "canceled",
      from: days(-100),
      to: days(-40),
    });
    await giveSeat(store.id, days(-100), days(600));
    await subscribe(store.customerId, {
      variantId,
      status: "active",
      from: days(-10),
      to: days(20),
    });
    expect((await getRevenue({ workspaceIds: [store.id] })).mrr).toBe(
      monthlyRevenueSar(pricedVariant(variantId), sarPerUsd),
    );
  });

  it.each(VARIANTS)("funnel MRR: %s", async (variantId) => {
    const now = new Date();
    const days = (n: number) => new Date(now.getTime() + n * 86_400_000);
    const store = await createStore(`funnel-${variantId}`);
    await subscribe(store.customerId, {
      variantId,
      status: "active",
      from: days(-10),
      to: days(20),
    });
    const mrr = async () =>
      (await getRevenue({ workspaceIds: [store.id] })).mrr;
    const expected = (cost: number) =>
      monthlyRevenueSar({ ...pricedVariant(variantId)!, cost }, sarPerUsd);

    expect(await mrr()).toBe(expected(listCost(variantId)));
    // A seat that has not started yet, one running, and one that has ended.
    for (const [from, to, cost] of [
      [days(5), days(700), listCost(variantId)],
      [days(-5), days(700), foundingCost(variantId)],
      [days(-800), days(-70), listCost(variantId)],
    ] as const) {
      await giveSeat(store.id, from, to);
      expect(await mrr()).toBe(expected(cost));
      await db.delete(foundingSeat);
    }
  });
});
