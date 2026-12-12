/**
 * Issue #585, portal providers (Stripe, LemonSqueezy, Polar, Dodo): the payer
 * finishes the cancel in the provider's portal, so the answer is stored as
 * `portal_pending`. It does not block a new attempt, is not counted in the
 * KPI and gets no win-back until the provider reports the period canceled.
 *
 * The provider is a stub returning a portal URL (no network).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { eq, inArray } from "@workspace/db";
import {
  customer,
  subscription,
  subscriptionCancellation,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import type { WinBackEmail } from "../modules/billing/win-back";

const PORTAL_URL = "https://billing.example.test/portal/session";

vi.mock("@workspace/billing-web/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/billing-web/server")>();
  return {
    ...actual,
    provider: "stripe",
    retention: { pause: false, downgrade: false },
    cancelSubscription: () => Promise.resolve({ url: PORTAL_URL }),
    canChangeRenewal: () => Promise.resolve(false),
  };
});

const { cancelSubscription, getCancelOptions } =
  await import("../modules/billing/cancel");
const { countCancellations, listCancellations } =
  await import("../modules/admin/cancellations/queries");
const { runWinBackPass } = await import("../modules/billing/win-back");

const RUN_ID = crypto.randomUUID().slice(0, 8);
const DAY = 24 * 60 * 60 * 1000;
const userIds: string[] = [];

interface Store {
  user: { id: string; email: string };
  subscriptionId: string;
}

/** A personal workspace with an active Stripe period. */
async function portalStore(label: string): Promise<Store> {
  const id = `portal-${label}-${RUN_ID}`;
  const email = `${id}@example.com`;
  await db.insert(user).values({ id, email, name: label, emailVerified: true });
  userIds.push(id);
  const [cust] = await db
    .insert(customer)
    .values({ referenceId: id, externalId: `cus_${id}`, provider: "stripe" })
    .returning();
  const [sub] = await db
    .insert(subscription)
    .values({
      customerId: cust!.id,
      externalId: `sub_${id}`,
      variantId: "price_test",
      status: "active",
      store: "stripe",
      periodStartsAt: new Date(Date.now() - DAY),
      periodEndsAt: new Date(Date.now() + 29 * DAY),
    })
    .returning();
  return { user: { id, email }, subscriptionId: sub!.id };
}

const cancelIn = (store: Store, reason: "price" | "switching_tool") =>
  cancelSubscription(
    {
      referenceId: store.user.id,
      subscriptionId: store.subscriptionId,
      reason,
      details: undefined,
      locale: "en",
      redirectUrl: "http://localhost:3000/dashboard/settings/billing",
    },
    store.user,
    {},
  );

const rowOf = async (subscriptionId: string) =>
  (
    await db
      .select()
      .from(subscriptionCancellation)
      .where(eq(subscriptionCancellation.subscriptionId, subscriptionId))
  )[0];

beforeAll(() => {
  process.env.URL ??= "http://localhost:3000";
});

afterAll(async () => {
  if (!userIds.length) return;
  await db.delete(customer).where(inArray(customer.referenceId, userIds));
  await db.delete(user).where(inArray(user.id, userIds));
});

describe("portal providers (#585)", () => {
  it("stores the answer as portal_pending and sends the payer to the portal", async () => {
    const store = await portalStore("pending");
    const before = await countCancellations(1);

    expect(await cancelIn(store, "price")).toMatchObject({
      outcome: "portal_pending",
      url: PORTAL_URL,
    });
    expect(await rowOf(store.subscriptionId)).toMatchObject({
      outcome: "portal_pending",
      reason: "price",
    });

    // Not canceled yet: the dialog stays, and a second try is allowed.
    expect(
      await getCancelOptions({
        referenceId: store.user.id,
        subscriptionId: store.subscriptionId,
      }),
    ).toMatchObject({ cancellation: { outcome: "portal_pending" } });
    expect(await cancelIn(store, "switching_tool")).toMatchObject({
      outcome: "portal_pending",
    });
    expect(await rowOf(store.subscriptionId)).toMatchObject({
      reason: "switching_tool",
    });

    // Not counted until the provider reports the period canceled.
    expect((await countCancellations(1)).total).toBe(before.total);
    await db
      .update(subscription)
      .set({ status: "canceled" })
      .where(eq(subscription.id, store.subscriptionId));
    const after = await countCancellations(1);
    expect(after.total).toBe(before.total + 1);
    expect(after.byReason.switching_tool).toBe(
      before.byReason.switching_tool + 1,
    );
    const { rows } = await listCancellations();
    expect(
      rows.find((row) => row.subscriptionId === store.subscriptionId),
    ).toMatchObject({ outcome: "canceled" });
  });

  it("gets no win-back email while the payer has not canceled in the portal", async () => {
    const store = await portalStore("wb");
    await cancelIn(store, "price");
    await db
      .update(subscriptionCancellation)
      .set({ createdAt: new Date(Date.now() - 20 * DAY) })
      .where(eq(subscriptionCancellation.subscriptionId, store.subscriptionId));
    await db
      .update(subscription)
      .set({ periodEndsAt: new Date(Date.now() - DAY) })
      .where(eq(subscription.id, store.subscriptionId));

    const send = vi.fn<(email: WinBackEmail) => Promise<void>>();
    await runWinBackPass({
      referenceIds: [store.user.id],
      isConfigured: () => true,
      send,
    });
    expect(send).not.toHaveBeenCalled();
    expect((await rowOf(store.subscriptionId))?.winBackAt).toBeNull();
  });

  it("gets the win-back once the provider reports the period canceled", async () => {
    const store = await portalStore("wb-done");
    await cancelIn(store, "price");
    await db
      .update(subscriptionCancellation)
      .set({ createdAt: new Date(Date.now() - 20 * DAY) })
      .where(eq(subscriptionCancellation.subscriptionId, store.subscriptionId));
    await db
      .update(subscription)
      .set({ status: "canceled", periodEndsAt: new Date(Date.now() - DAY) })
      .where(eq(subscription.id, store.subscriptionId));

    const send = vi.fn<(email: WinBackEmail) => Promise<void>>(() =>
      Promise.resolve(),
    );
    expect(
      await runWinBackPass({
        referenceIds: [store.user.id],
        isConfigured: () => true,
        send,
      }),
    ).toMatchObject({ sent: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({ to: store.user.email });
  });
});
