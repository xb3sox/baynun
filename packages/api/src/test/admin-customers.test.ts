import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq } from "@workspace/db";
import {
  customer,
  order,
  organization,
  subscription,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { getCustomers } from "../modules/admin/customers/queries";

/**
 * The admin billing accounts list joins both subscriptions and orders, so each
 * one used to be counted once for every row of the other list.
 */
const RUN_ID = crypto.randomUUID().slice(0, 8);
const ORG_ID = `org-cus-${RUN_ID}`;
const NAME = `Counted ${RUN_ID}`;

const list = (range: {
  subscriptions?: [number, number];
  orders?: [number, number];
}) => getCustomers({ page: 1, perPage: 10, q: NAME, ...range });

beforeAll(async () => {
  await db.insert(organization).values({
    id: ORG_ID,
    name: NAME,
    slug: `counted-${RUN_ID}`,
    createdAt: new Date(),
  });
  const [row] = await db
    .insert(customer)
    .values({
      referenceId: ORG_ID,
      externalId: `cus-${RUN_ID}`,
      provider: "stripe",
    })
    .returning({ id: customer.id });
  const item = (externalId: string) => ({
    customerId: row!.id,
    externalId: `${externalId}-${RUN_ID}`,
    variantId: "premium-monthly",
    store: "stripe",
  });
  await db.insert(subscription).values(
    ["s1", "s2"].map((id) => ({
      ...item(id),
      status: "active" as const,
      periodStartsAt: new Date(),
      periodEndsAt: new Date(),
    })),
  );
  await db.insert(order).values(
    ["o1", "o2", "o3"].map((id) => ({
      ...item(id),
      status: "succeeded" as const,
    })),
  );
});

afterAll(async () => {
  await db.delete(customer).where(eq(customer.referenceId, ORG_ID));
  await db.delete(organization).where(eq(organization.id, ORG_ID));
});

describe("admin billing accounts list", () => {
  it("counts each subscription and order once", async () => {
    const { data } = await list({});
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ subscriptions: 2, orders: 3 });
  });

  it("filters by the same counts", async () => {
    expect((await list({ subscriptions: [2, 2] })).data).toHaveLength(1);
    expect((await list({ orders: [3, 3] })).data).toHaveLength(1);
    expect((await list({ orders: [4, 9] })).data).toHaveLength(0);
  });
});
