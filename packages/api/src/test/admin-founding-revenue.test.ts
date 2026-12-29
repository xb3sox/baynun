/**
 * Issue #1081: the admin revenue and margin numbers count a Founding-50 store
 * at the price it pays: list before its seat starts, founding inside the
 * window, list again after it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { foundingPrice } from "@workspace/billing";
import { inArray } from "@workspace/db";
import {
  customer,
  foundingSeat,
  organization,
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
const seat = {
  planId: "starter",
  startsAt: START,
  endsAt: END,
} as typeof foundingSeat.$inferSelect;

describe.each(VARIANTS)("paidVariant %s (#1081)", (variantId) => {
  const costAt = (
    moment: Date,
    { periodEndsAt = at(5), store = "stripe", held = seat } = {},
  ) =>
    paidVariant(variantId, { seat: held, periodEndsAt, store }, moment)?.cost;

  it("is founding from the start moment up to the end moment", () => {
    expect(costAt(before(START))).toBe(listCost(variantId));
    expect(costAt(START)).toBe(foundingCost(variantId));
    expect(costAt(before(END))).toBe(foundingCost(variantId));
    expect(costAt(END)).toBe(listCost(variantId));
  });

  it("keeps a month-end period the billing rule still calls founding", () => {
    const periodEndsAt = at(3, 4, YEAR + 2);
    expect(costAt(END, { periodEndsAt })).toBe(foundingCost(variantId));
    expect(costAt(periodEndsAt, { periodEndsAt })).toBe(listCost(variantId));
  });

  it("splits a period past the window on Stripe, not on Moyasar", () => {
    const periodEndsAt = at(9, 1, YEAR + 2);
    const moment = at(2, 1, YEAR + 2);
    expect(costAt(moment, { periodEndsAt })).toBe(foundingCost(variantId));
    expect(costAt(moment, { periodEndsAt, store: "moyasar" })).toBe(
      listCost(variantId),
    );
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
      // June: the window has ended.
      expect(await revenue(store.id, 6)).toBeCloseTo(list, 1);
    },
  );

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
