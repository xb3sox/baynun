/**
 * Issue #1081: the admin revenue and margin numbers count a Founding-50 store
 * at the price it pays, and at list price once that no longer applies.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { findVariantById, foundingPrice } from "@workspace/billing";
import { eq, inArray } from "@workspace/db";
import {
  customer,
  foundingSeat,
  organization,
  subscription,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { paidVariant } from "../modules/admin/funnel/mrr";
import { getMarginReport } from "../modules/admin/margins/queries";
import {
  FOUNDING_LOCK_TIMEOUT_MS,
  lockFoundingSeats,
} from "./founding-seat-lock";

const VARIANT = "starter-month-sar";
const variant = findVariantById(VARIANT);
const LIST = variant && "cost" in variant ? variant.cost : 0;
const FOUNDING = foundingPrice(LIST);

const RUN_ID = crypto.randomUUID().slice(0, 8);
/** A past month no other suite uses, so the report is this run's alone. */
const YEAR = 1801 + Math.floor(Math.random() * 90);
const at = (month: number, day = 1) =>
  new Date(Date.UTC(YEAR, month - 1, day, 12));

const seat = {
  planId: "starter",
  startsAt: at(1),
  endsAt: at(12),
} as typeof foundingSeat.$inferSelect;

describe("paidVariant (#1081)", () => {
  it.each([
    ["inside the founding window", seat, VARIANT, at(4), FOUNDING],
    ["after a change of plan", seat, "growth-month-sar", at(4), null],
    ["once the window has ended", seat, VARIANT, at(12, 20), null],
    [
      "with a seat reserved but never paid",
      { ...seat, startsAt: null, endsAt: null },
      VARIANT,
      at(4),
      null,
    ],
    ["without a seat", null, VARIANT, at(4), null],
  ])("prices a period %s", (_, held, variantId, periodEndsAt, founding) => {
    const list = findVariantById(variantId);
    expect(paidVariant(variantId, held, periodEndsAt)?.cost).toBe(
      founding ?? (list && "cost" in list ? list.cost : undefined),
    );
  });
});

describe("margin report (#1081)", () => {
  const workspaceId = `founding-revenue-${RUN_ID}`;
  let unlock: () => Promise<void>;

  beforeAll(async () => {
    unlock = await lockFoundingSeats();
    await db.delete(foundingSeat);
    await db.insert(organization).values({
      id: workspaceId,
      name: workspaceId,
      slug: workspaceId,
      createdAt: at(1),
    });
    const [buyer] = await db
      .insert(customer)
      .values({
        referenceId: workspaceId,
        externalId: `cus-${RUN_ID}`,
        provider: "stripe",
      })
      .returning({ id: customer.id });
    await db.insert(subscription).values({
      customerId: buyer!.id,
      externalId: `sub-${RUN_ID}`,
      variantId: VARIANT,
      status: "active",
      store: "stripe",
      periodStartsAt: at(3),
      periodEndsAt: at(4),
      createdAt: at(1),
    });
  }, FOUNDING_LOCK_TIMEOUT_MS);

  afterAll(async () => {
    await db.delete(foundingSeat);
    await unlock();
    await db.delete(customer).where(eq(customer.referenceId, workspaceId));
    await db
      .delete(organization)
      .where(inArray(organization.id, [workspaceId]));
  });

  const revenue = async () =>
    (await getMarginReport(`${YEAR}-03`)).rows.find(
      (row) => row.workspaceId === workspaceId,
    )?.revenueUsd ?? 0;

  it("earns the founding price while the store holds a seat", async () => {
    const list = await revenue();
    expect(list).toBeGreaterThan(0);

    await db.insert(foundingSeat).values({
      seat: 1,
      workspaceId,
      planId: "starter",
      reservedAt: at(1),
      startsAt: at(1),
      endsAt: at(12),
    });

    expect(await revenue()).toBeCloseTo((list * FOUNDING) / LIST, 1);
  });
});
