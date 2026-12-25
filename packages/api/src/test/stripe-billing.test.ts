/**
 * Issue #839: Stripe is the launch billing provider. Checkout, activation,
 * plan change, cancel and the webhook run through the app router against a
 * stubbed Stripe SDK (Stripe test-mode shaped fixtures, no network). Webhook
 * signatures are real: built with the test secret and checked by the SDK.
 * ZATCA tax invoices and top-up packs are off while Stripe is selected.
 */
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import { customer, subscription, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

const { stripeStub, PRICES } = vi.hoisted(() => {
  /** Stripe prices by lookup key (our catalog variant id). */
  const prices: Record<string, string> = {
    "starter-month-sar": "price_test_starter_month",
    "growth-month-sar": "price_test_growth_month",
  };
  const stub = {
    customers: new Map<string, { id: string }>(),
    subscriptions: new Map<string, object>(),
    sessions: [] as Record<string, unknown>[],
    portals: [] as Record<string, unknown>[],
    /** What Stripe charges for the next session. */
    total: 0,
  };
  return { stripeStub: stub, PRICES: prices };
});

vi.mock("../../../billing/web/src/providers/stripe/sdk", async (orig) => {
  // Typed locally: a type import would pull billing-web's sources into this
  // package's program.
  const actual = await orig<{ stripe: () => { webhooks: object } }>();
  let n = 0;
  const fake = {
    // The real SDK's signature check, so a forged event is refused.
    get webhooks() {
      return actual.stripe().webhooks;
    },
    prices: {
      list: ({ lookup_keys }: { lookup_keys: string[] }) => {
        const key = lookup_keys[0] ?? "";
        const id = PRICES[key];
        return Promise.resolve({
          data: id ? [{ id, lookup_key: key, active: true }] : [],
        });
      },
    },
    customers: {
      create: (data: Record<string, unknown>) => {
        const created = { id: `cus_test_${++n}`, ...data };
        stripeStub.customers.set(created.id, created);
        return Promise.resolve(created);
      },
      retrieve: (id: string) => Promise.resolve(stripeStub.customers.get(id)),
    },
    checkout: {
      sessions: {
        create: (params: Record<string, unknown>) => {
          const id = `cs_test_${++n}`;
          stripeStub.sessions.push({ ...params, id, status: "open" });
          return Promise.resolve({
            id,
            amount_total: stripeStub.total,
            url: `https://checkout.stripe.com/c/pay/${id}`,
          });
        },
        // Like the SDK's list: awaitable and auto-paginating.
        list: ({ customer, status }: { customer: string; status: string }) => {
          const data = stripeStub.sessions.filter(
            (s) => s.customer === customer && s.status === status,
          );
          return Object.assign(Promise.resolve({ data, has_more: false }), {
            [Symbol.asyncIterator]: () => data.values(),
          });
        },
        expire: (id: string) => {
          const session = stripeStub.sessions.find((s) => s.id === id);
          if (session) session.status = "expired";
          return Promise.resolve(session);
        },
      },
    },
    billingPortal: {
      sessions: {
        create: (params: Record<string, unknown>) => {
          stripeStub.portals.push(params);
          return Promise.resolve({
            url: "https://billing.stripe.com/p/session/test_portal",
          });
        },
      },
    },
    subscriptions: {
      retrieve: (id: string) =>
        Promise.resolve(stripeStub.subscriptions.get(id)),
    },
    promotionCodes: { list: () => Promise.resolve({ data: [] }) },
  };
  return { stripe: () => fake };
});

vi.mock("@workspace/billing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@workspace/billing")>();
  // Paid checkout ships off; the owner opens it once the prices exist.
  return { ...actual, PAID_CHECKOUT_ENABLED: true };
});

const { appRouter } = await import("../index");
const { addVat, findVariantById } = await import("@workspace/billing");
const { cancelSubscription } = await import("../modules/billing/cancel");

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const WEBHOOK_SECRET = "whsec_ci_not_a_real_secret";
const DAY = 24 * 60 * 60;
const userIds: string[] = [];

interface Actor {
  id: string;
  email: string;
  cookie: string;
}

let owner: Actor;

async function signIn(label: string): Promise<Actor> {
  const email = `stripe-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  userIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, signUp.user.id));
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
  return { id: signUp.user.id, email, cookie };
}

const call = (actor: Actor, path: string, body?: unknown) =>
  appRouter.request(`${ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      cookie: actor.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** The page shows a total and, here, Stripe charges the same. */
const checkout = (actor: Actor, variantId: string) => {
  const variant = findVariantById(variantId);
  stripeStub.total =
    variant && "cost" in variant ? addVat(variant.cost ?? 0) : 0;
  return call(actor, "/api/billing/checkout", {
    variant: { id: variantId },
    referenceId: actor.id,
    shownTotal: stripeStub.total,
    redirect: {
      success: `${ORIGIN}/billing/success`,
      cancel: `${ORIGIN}/billing/cancel`,
    },
  });
};

/** A Stripe-signed webhook delivery (the `Stripe-Signature` scheme). */
const signedWebhook = (event: object, secret = WEBHOOK_SECRET) => {
  const payload = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", secret)
    .update(`${t}.${payload}`)
    .digest("hex");
  return appRouter.request(`${ORIGIN}/api/billing/webhook/stripe`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": `t=${t},v1=${v1}`,
    },
    body: payload,
  });
};

/** A test-mode subscription as `subscriptions.retrieve` returns it. */
const stripeSubscription = (
  id: string,
  customerId: string,
  variantId: string,
  status: string,
  price: object = {
    id: PRICES[variantId],
    lookup_key: variantId,
    metadata: { variant_id: variantId },
  },
) => {
  const start = Math.floor(Date.now() / 1000);
  return {
    id,
    object: "subscription",
    customer: customerId,
    status,
    trial_start: null,
    trial_end: null,
    items: {
      data: [
        {
          id: `si_${id}`,
          current_period_start: start,
          current_period_end: start + 30 * DAY,
          price,
        },
      ],
    },
  };
};

const subscriptionEvent = (
  type: string,
  sub: { id: string; customer: string },
) => ({
  id: `evt_${crypto.randomUUID()}`,
  object: "event",
  type,
  data: {
    object: { id: sub.id, object: "subscription", customer: sub.customer },
  },
});

const subscriptionRow = (externalId: string) =>
  db
    .select()
    .from(subscription)
    .where(eq(subscription.externalId, externalId))
    .then((rows) => rows[0]);

beforeAll(async () => {
  owner = await signIn("owner");
});

afterAll(async () => {
  if (!userIds.length) return;
  await db.delete(customer).where(inArray(customer.referenceId, userIds));
  await db.delete(user).where(inArray(user.id, userIds));
});

describe("Stripe launch billing (#839)", () => {
  let customerId = "";
  const subId = `sub_test_${RUN_ID}`;

  it("opens Stripe Checkout at the price whose lookup key is the variant", async () => {
    const res = await checkout(owner, "starter-month-sar");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com\//),
    });
    const session = stripeStub.sessions.at(-1)!;
    expect(session).toMatchObject({
      mode: "subscription",
      line_items: [{ price: "price_test_starter_month", quantity: 1 }],
    });
    const [row] = await db
      .select()
      .from(customer)
      .where(eq(customer.referenceId, owner.id));
    expect(row).toMatchObject({ provider: "stripe" });
    customerId = row!.externalId;
    expect(session.customer).toBe(customerId);
  });

  it("refuses a variant with no Stripe price (no checkout opened)", async () => {
    const before = stripeStub.sessions.length;
    const res = await checkout(owner, "growth-year-sar");
    expect(res.ok).toBe(false);
    expect(stripeStub.sessions.length).toBe(before);
  });

  it("refuses top-up packs: only Moyasar payments grant their credits", async () => {
    const before = stripeStub.sessions.length;
    const res = await checkout(owner, "topup-1000");
    expect(res.status).toBe(403);
    expect(stripeStub.sessions.length).toBe(before);
  });

  it("expires the unpaid checkout when another opens (no two payable subscriptions)", async () => {
    const first = await checkout(owner, "starter-month-sar");
    const second = await checkout(owner, "growth-month-sar");
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const open = stripeStub.sessions.filter(
      (s) => s.customer === customerId && s.status === "open",
    );
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      line_items: [{ price: "price_test_growth_month", quantity: 1 }],
    });
  });

  it("activates the subscription when the signed checkout completes", async () => {
    stripeStub.subscriptions.set(
      subId,
      stripeSubscription(subId, customerId, "starter-month-sar", "active"),
    );
    const res = await signedWebhook({
      id: `evt_${crypto.randomUUID()}`,
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_done",
          object: "checkout.session",
          mode: "subscription",
          customer: customerId,
          subscription: subId,
        },
      },
    });
    expect(res.status).toBe(200);
    expect(await subscriptionRow(subId)).toMatchObject({
      store: "stripe",
      status: "active",
      variantId: "starter-month-sar",
    });
  });

  it("refuses a second subscription beside the live one (no double billing)", async () => {
    const before = stripeStub.sessions.length;
    const res = await checkout(owner, "growth-month-sar");
    expect(res.status).toBe(409);
    expect(stripeStub.sessions.length).toBe(before);
  });

  it("follows a plan change made in Stripe, by price metadata", async () => {
    // The lookup key moved to a newer price: metadata still maps this one.
    stripeStub.subscriptions.set(
      subId,
      stripeSubscription(subId, customerId, "growth-month-sar", "active", {
        id: "price_test_growth_month_old",
        lookup_key: null,
        metadata: { variant_id: "growth-month-sar" },
      }),
    );
    const res = await signedWebhook(
      subscriptionEvent("customer.subscription.updated", {
        id: subId,
        customer: customerId,
      }),
    );
    expect(res.status).toBe(200);
    expect(await subscriptionRow(subId)).toMatchObject({
      variantId: "growth-month-sar",
      status: "active",
    });
  });

  it("never maps an unknown price to a plan (the row is left as it was)", async () => {
    stripeStub.subscriptions.set(
      subId,
      stripeSubscription(subId, customerId, "growth-month-sar", "active", {
        id: "price_test_unmapped",
        lookup_key: null,
        metadata: {},
      }),
    );
    const res = await signedWebhook(
      subscriptionEvent("customer.subscription.updated", {
        id: subId,
        customer: customerId,
      }),
    );
    expect(res.ok).toBe(false);
    expect(await subscriptionRow(subId)).toMatchObject({
      variantId: "growth-month-sar",
      status: "active",
    });
  });

  it("sends cancel to the Stripe portal, then ends the period on deletion", async () => {
    const row = await subscriptionRow(subId);
    const result = await cancelSubscription(
      {
        referenceId: owner.id,
        subscriptionId: row!.id,
        reason: "switching_tool",
        details: undefined,
        locale: "en",
        redirectUrl: `${ORIGIN}/billing`,
      },
      { id: owner.id, email: owner.email },
      {},
    );
    expect(result).toMatchObject({
      outcome: "portal_pending",
      url: "https://billing.stripe.com/p/session/test_portal",
    });
    expect(stripeStub.portals.at(-1)).toMatchObject({ customer: customerId });

    stripeStub.subscriptions.set(
      subId,
      stripeSubscription(subId, customerId, "growth-month-sar", "canceled"),
    );
    const res = await signedWebhook(
      subscriptionEvent("customer.subscription.deleted", {
        id: subId,
        customer: customerId,
      }),
    );
    expect(res.status).toBe(200);
    expect(await subscriptionRow(subId)).toMatchObject({ status: "canceled" });
  });

  it("refuses a webhook with a forged or missing signature", async () => {
    const event = subscriptionEvent("customer.subscription.updated", {
      id: subId,
      customer: customerId,
    });
    const forged = await signedWebhook(event, "whsec_attacker_secret");
    expect(forged.status).toBe(400);
    const unsigned = await appRouter.request(
      `${ORIGIN}/api/billing/webhook/stripe`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(event),
      },
    );
    expect(unsigned.status).toBe(400);
    expect(await subscriptionRow(subId)).toMatchObject({ status: "canceled" });
  });

  it("does not require the Moyasar keys while Stripe is selected", async () => {
    const { preset } = await import("@workspace/billing-web/moyasar/env");
    expect(preset.server.MOYASAR_SECRET_KEY.safeParse(undefined).success).toBe(
      true,
    );
    expect(
      preset.server.MOYASAR_WEBHOOK_SECRET.safeParse(undefined).success,
    ).toBe(true);
  });

  it("hides ZATCA tax invoices: Stripe sends invoices and receipts", async () => {
    const list = await call(
      owner,
      `/api/billing/invoices?referenceId=${owner.id}`,
    );
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual([]);
    const one = await call(
      owner,
      `/api/billing/invoices/any-id?referenceId=${owner.id}`,
    );
    expect(one.status).toBe(404);
  });
});
