import { defineEnv } from "envin";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, desc, eq, inArray } from "@workspace/db";
import {
  auditEvent,
  customer,
  order,
  organization,
  paymentAttempt,
  paymentEvent,
  subscription,
  taxInvoice,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { createMoyasarSimulator } from "./moyasar-simulator";

import type {
  RenewalDowngradeNotice,
  RenewalDunningNotice,
  RenewalNotice,
} from "@workspace/billing-web/moyasar";

const SECRET = vi.hoisted(() => {
  const secret = "whsec_test_moyasar_0123456789";
  process.env.MOYASAR_SECRET_KEY = "sk_test_simulated";
  process.env.MOYASAR_WEBHOOK_SECRET = secret;
  return secret;
});

/**
 * Suite switches: paid checkout on (it ships off), and the suite's prices are
 * charged as-is unless a test turns on the real VAT addition.
 */
const pricing = vi.hoisted(() => ({ checkoutEnabled: true, vat: false }));

// Give the suite its own server-side prices.
vi.mock("@workspace/billing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@workspace/billing")>();
  const base = { type: "flat", custom: false, hidden: false } as const;
  // A real premium variant id, priced in SAR here, so entitlements resolve
  // the premium plan from it (plan lookup reads the real catalog).
  const premium = actual.config.plans
    .find((plan) => plan.id === "starter")!
    .variants.find((v) => v.model === "recurring" && v.interval === "month")!;
  const variants: Record<string, unknown> = {
    [premium.id]: {
      ...base,
      id: premium.id,
      cost: 19_900,
      currency: "sar",
      model: "recurring",
      interval: "month",
    },
    "sar-month": {
      ...base,
      id: "sar-month",
      cost: 9_900,
      currency: "sar",
      model: "recurring",
      interval: "month",
    },
    "sar-once": {
      ...base,
      id: "sar-once",
      cost: 50_000,
      currency: "sar",
      model: "one-time",
    },
    "usd-month": {
      ...base,
      id: "usd-month",
      cost: 1_900,
      currency: "usd",
      model: "recurring",
      interval: "month",
    },
  };
  return {
    ...actual,
    // Founding-50 seats are global; founding-checkout.test.ts owns them.
    FOUNDING_OFFER: { ...actual.FOUNDING_OFFER, stores: 0 },
    get PAID_CHECKOUT_ENABLED() {
      return pricing.checkoutEnabled;
    },
    addVat: (cost: number) => (pricing.vat ? actual.addVat(cost) : cost),
    findVariantById: (id: string) =>
      (variants[id] as ReturnType<typeof actual.findVariantById>) ??
      actual.findVariantById(id),
  };
});

// Moyasar stays re-selectable after the Saudi CR (#839): pin it here.
vi.mock("@workspace/billing-web/server", () =>
  import("./pin-moyasar").then((m) => m.moyasarServer()),
);
vi.mock("@workspace/billing-web/provider", () =>
  import("./pin-moyasar").then((m) => m.moyasarProvider()),
);

const { appRouter } = await import("../index");
const {
  addInterval,
  classifyPayment,
  ledgerEventsFor,
  otherPaymentReason,
  renewMoyasarSubscriptions,
  strategy: moyasar,
  transition,
} = await import("@workspace/billing-web/moyasar");
const { runBillingReconciliation } =
  await import("../modules/billing/reconcile");
const {
  addVat,
  config: billingConfig,
  findVariantById,
} = await import("@workspace/billing");
/** The real premium monthly variant (priced in SAR by the mock above). */
const PREMIUM = billingConfig.plans
  .find((plan) => plan.id === "starter")!
  .variants.find((v) => v.model === "recurring" && v.interval === "month")!.id;
const { preset } = await import("@workspace/billing-web/moyasar/env");

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];
const redirect = {
  success: `${ORIGIN}/billing/success`,
  cancel: `${ORIGIN}/billing/cancel`,
};

const sim = createMoyasarSimulator(globalThis.fetch);

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string, verified = true): Promise<Actor> {
  const email = `moyasar-${label}-${RUN_ID}@example.com`;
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
  if (!verified) {
    await db
      .update(user)
      .set({ emailVerified: false })
      .where(eq(user.id, signUp.user.id));
  }
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
  return { id: signUp.user.id, cookie };
}

const call = (actor: Actor, path: string, body: unknown, method = "POST") =>
  appRouter.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      cookie: actor.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });

async function createOrg(owner: Actor, label: string) {
  const slug = `moy-${label}-${RUN_ID}`;
  const res = await call(owner, "/api/auth/organization/create", {
    name: slug,
    slug,
  });
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  return id;
}

/** What the page shows for a variant: this suite's price, VAT when on. */
const shownTotalOf = (id: string) => {
  const variant = findVariantById(id);
  return variant && "cost" in variant ? addVat(variant.cost ?? 0) : 0;
};

const checkout = (
  actor: Actor,
  referenceId: string,
  body: { variant?: { id: string }; [key: string]: unknown } = {},
) =>
  call(actor, "/api/billing/checkout", {
    variant: { id: "sar-month" },
    referenceId,
    shownTotal: shownTotalOf(body.variant?.id ?? "sar-month"),
    redirect,
    ...body,
  });

/** Checkout through the API; returns the pending attempt row. */
async function startCheckout(
  actor: Actor,
  referenceId: string,
  variant?: string,
) {
  const res = await checkout(
    actor,
    referenceId,
    variant ? { variant: { id: variant } } : {},
  );
  expect(res.status).toBe(200);
  const [attempt] = await db
    .select()
    .from(paymentAttempt)
    .where(eq(paymentAttempt.referenceId, referenceId))
    .orderBy(desc(paymentAttempt.createdAt))
    .limit(1);
  expect(attempt?.providerInvoiceId).toBeTruthy();
  return attempt!;
}

const webhook = (
  paymentId: string,
  type = "payment_paid",
  secret: string | null = SECRET,
) =>
  appRouter.request(`${ORIGIN}/api/billing/webhook/moyasar`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      type,
      created_at: new Date().toISOString(),
      ...(secret === null ? {} : { secret_token: secret }),
      account_name: "test",
      live: false,
      // Body fields are untrusted: these must never be used.
      data: { id: paymentId, status: "paid", amount: 1, currency: "SAR" },
    }),
  });

const attemptById = async (id: string) =>
  (await db.select().from(paymentAttempt).where(eq(paymentAttempt.id, id)))[0]!;

const subscriptionsOf = async (referenceId: string) =>
  db
    .select({ sub: subscription })
    .from(subscription)
    .innerJoin(customer, eq(customer.id, subscription.customerId))
    .where(eq(customer.referenceId, referenceId))
    .then((rows) => rows.map((row) => row.sub));

const auditsOf = (workspaceId: string, action: string) =>
  db
    .select()
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, workspaceId),
        eq(auditEvent.action, action),
      ),
    );

let owner: Actor;
let otherOwner: Actor;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  vi.stubGlobal("fetch", sim.fetch);
  owner = await signIn("owner");
  otherOwner = await signIn("other");
  orgA = await createOrg(owner, "a");
  orgB = await createOrg(otherOwner, "b");
}, 60_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  const refs = [...orgIds, ...userIds];
  if (refs.length) {
    await db
      .delete(paymentAttempt)
      .where(inArray(paymentAttempt.referenceId, refs));
    await db
      .delete(paymentEvent)
      .where(inArray(paymentEvent.referenceId, refs));
    await db.delete(customer).where(inArray(customer.referenceId, refs));
  }
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("moyasar provider config", () => {
  const parse = (env: Record<string, string>) =>
    defineEnv({ ...preset, skip: false, env });

  it("fails fast when selected without keys", () => {
    expect(() => parse({})).toThrow("Invalid environment variables");
    expect(() =>
      parse({
        MOYASAR_SECRET_KEY: "not-a-key",
        MOYASAR_WEBHOOK_SECRET: SECRET,
      }),
    ).toThrow("Invalid environment variables");
    expect(() =>
      parse({
        MOYASAR_SECRET_KEY: "sk_test_x",
        MOYASAR_WEBHOOK_SECRET: "short",
      }),
    ).toThrow("Invalid environment variables");
  });

  it("accepts test keys", () => {
    const env = parse({
      MOYASAR_SECRET_KEY: "sk_test_abc",
      MOYASAR_WEBHOOK_SECRET: SECRET,
    });
    expect(env.MOYASAR_SECRET_KEY).toBe("sk_test_abc");
  });
});

describe("moyasar checkout", () => {
  it("prices from server config, SAR halalas, tenant metadata, pending record", async () => {
    const before = sim.requests.length;
    const res = await checkout(owner, orgA, { amount: 1, currency: "USD" });
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    expect(url).toMatch(/^https:\/\/checkout\.moyasar\.com\/invoices\//);

    const sent = sim.requests.slice(before);
    expect(sent).toHaveLength(1);
    const [req] = sent;
    expect(req!.method).toBe("POST");
    expect(req!.path).toBe("/invoices");
    expect(req!.authorization).toBe(
      `Basic ${Buffer.from("sk_test_simulated:").toString("base64")}`,
    );
    expect(req!.body).toMatchObject({
      amount: 9_900,
      currency: "SAR",
      success_url: redirect.success,
      back_url: redirect.cancel,
      metadata: { referenceId: orgA, variantId: "sar-month" },
    });
    expect(req!.body).not.toHaveProperty("callback_url");

    const [attempt] = await db
      .select()
      .from(paymentAttempt)
      .where(
        eq(
          paymentAttempt.id,
          (req!.body!.metadata as { attemptId: string }).attemptId,
        ),
      );
    expect(attempt).toMatchObject({
      provider: "moyasar",
      referenceId: orgA,
      amount: 9_900,
      currency: "SAR",
      interval: "month",
      status: "pending",
    });
    expect(attempt!.providerInvoiceId).toBeTruthy();
    expect(await auditsOf(orgA, "billing.checkout.created")).not.toHaveLength(
      0,
    );
  });

  it("charges the pre-VAT catalog price plus 15% VAT", async () => {
    pricing.vat = true;
    try {
      const before = sim.requests.length;
      expect((await checkout(owner, orgA)).status).toBe(200);
      const [req] = sim.requests.slice(before);
      expect(req!.body).toMatchObject({ amount: 11_385, currency: "SAR" });
    } finally {
      pricing.vat = false;
    }
  });

  it("refuses paid checkout while payments are switched off", async () => {
    pricing.checkoutEnabled = false;
    try {
      const before = sim.requests.length;
      const res = await checkout(owner, orgA);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        code: "billing:error.checkoutDisabled",
      });
      expect(sim.requests.length).toBe(before);
    } finally {
      pricing.checkoutEnabled = true;
    }
  });

  it("refuses variants it cannot price in SAR, and discount codes", async () => {
    expect(
      (await checkout(owner, orgA, { variant: { id: "usd-month" } })).status,
    ).toBe(400);
    expect(
      (await checkout(owner, orgA, { variant: { id: "nope" } })).status,
    ).toBe(404);
    expect(
      (await checkout(owner, orgA, { discount: { code: "50OFF" } })).status,
    ).toBe(400);
  });

  it("keeps the verified-user and tenant gates", async () => {
    const unverified = await signIn("unverified", false);
    expect((await checkout(unverified, unverified.id)).status).toBe(403);
    // Not a member of org A.
    expect((await checkout(otherOwner, orgA)).status).toBe(403);
  });

  it("has no hosted portal and says so", async () => {
    const res = await call(
      owner,
      `/api/billing/portal?redirectUrl=${encodeURIComponent(redirect.success)}&referenceId=${orgA}`,
      undefined,
      "GET",
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: null });
  });
});

describe("moyasar webhook", () => {
  it("rejects a missing or wrong secret before calling Moyasar", async () => {
    const attempt = await startCheckout(owner, orgA);
    const payment = sim.pay(attempt.providerInvoiceId!);
    const before = sim.requests.length;
    expect((await webhook(payment.id, "payment_paid", null)).status).toBe(401);
    expect(
      (await webhook(payment.id, "payment_paid", `${SECRET}x`)).status,
    ).toBe(401);
    expect((await webhook(payment.id, "payment_paid", "")).status).toBe(401);
    expect(sim.requests.length).toBe(before);
    expect((await attemptById(attempt.id)).status).toBe("pending");
  });

  it("activates the period exactly once under duplicate deliveries", async () => {
    const referenceId = await createOrg(owner, "dup");
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!);

    // Concurrent deliveries: one applies, the others are answered 409 at
    // once (Moyasar retries) or see the applied state.
    const results = await Promise.all([
      webhook(payment.id),
      webhook(payment.id),
      webhook(payment.id),
    ]);
    for (const res of results) expect([200, 409]).toContain(res.status);
    expect(results.some((res) => res.status === 200)).toBe(true);
    // Retries land after the first delivery committed.
    expect((await webhook(payment.id)).status).toBe(200);
    expect((await webhook(payment.id)).status).toBe(200);

    const subs = await subscriptionsOf(referenceId);
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({
      status: "active",
      store: "moyasar",
      variantId: "sar-month",
    });
    const days =
      (subs[0]!.periodEndsAt.getTime() - subs[0]!.periodStartsAt.getTime()) /
      86_400_000;
    expect(days).toBeGreaterThanOrEqual(28);
    expect(days).toBeLessThanOrEqual(31);

    const row = await attemptById(attempt.id);
    expect(row).toMatchObject({
      status: "paid",
      providerPaymentId: payment.id,
      subscriptionId: subs[0]!.id,
    });
    expect(
      await auditsOf(referenceId, "billing.payment.confirmed"),
    ).toHaveLength(1);

    // A stale failure after payment never downgrades.
    sim.setPayment(payment.id, { status: "failed" });
    await webhook(payment.id, "payment_failed");
    expect((await attemptById(attempt.id)).status).toBe("paid");
  }, 30_000);

  it("never activates a payment that is already refunded (out of order)", async () => {
    const referenceId = await createOrg(owner, "ooo");
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!, {
      status: "refunded",
      refunded: 9_900,
    });

    // payment_paid arrives late, after the refund: the re-fetch wins.
    expect((await webhook(payment.id, "payment_paid")).status).toBe(200);
    expect((await webhook(payment.id, "payment_refunded")).status).toBe(200);

    expect(await subscriptionsOf(referenceId)).toHaveLength(0);
    // Unpaid invoice: recorded, still payable, never activated.
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "failed",
      failureReason: "refunded",
    });
    expect(
      await auditsOf(referenceId, "billing.payment.refunded"),
    ).toHaveLength(1);
  });

  it("a paid delivery paused before the lock cannot grant after a refund", async () => {
    const referenceId = await createOrg(owner, "race");
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!);

    // Delivery 1 reads "paid" for routing, then stalls before locking.
    const paused = sim.pauseNext(`/payments/${payment.id}`);
    const late = webhook(payment.id, "payment_paid");
    await paused.reached;

    // Meanwhile the payment is refunded and that delivery commits.
    sim.setPayment(payment.id, { status: "refunded", refunded: 9_900 });
    expect((await webhook(payment.id, "payment_refunded")).status).toBe(200);

    paused.release();
    expect((await late).status).toBe(200);
    expect(await subscriptionsOf(referenceId)).toHaveLength(0);
    expect((await attemptById(attempt.id)).status).toBe("failed");
  });

  it("answers 409 instead of waiting while another delivery holds the invoice", async () => {
    const referenceId = await createOrg(owner, "nowait");
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!);

    // Delivery 1 stalls on its re-fetch, i.e. while holding the row lock.
    const paused = sim.pauseNext(`/payments/${payment.id}`, 1);
    const first = webhook(payment.id);
    await paused.reached;
    expect((await webhook(payment.id)).status).toBe(409);

    paused.release();
    expect((await first).status).toBe(200);
    expect((await attemptById(attempt.id)).status).toBe("paid");
  });

  it("records a failed payment without changing the plan", async () => {
    const referenceId = await createOrg(owner, "fail");
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!, { status: "failed" });

    expect((await webhook(payment.id, "payment_failed")).status).toBe(200);
    expect((await attemptById(attempt.id)).status).toBe("failed");
    expect(await subscriptionsOf(referenceId)).toHaveLength(0);
    expect(await auditsOf(referenceId, "billing.payment.failed")).toHaveLength(
      1,
    );

    // The payer retries on the same invoice and succeeds.
    const retry = sim.pay(attempt.providerInvoiceId!);
    await webhook(retry.id);
    expect((await attemptById(attempt.id)).status).toBe("paid");
    expect(await subscriptionsOf(referenceId)).toHaveLength(1);
  });

  it.each([
    ["amount", { amount: 100 }],
    ["currency", { currency: "USD" }],
  ] as const)("rejects and audits a %s mismatch", async (reason, overrides) => {
    const referenceId = await createOrg(owner, `mm-${reason}`);
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!, overrides);

    expect((await webhook(payment.id)).status).toBe(200);
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "rejected",
      failureReason: reason,
    });
    expect(await subscriptionsOf(referenceId)).toHaveLength(0);
    const audits = await auditsOf(referenceId, "billing.payment.rejected");
    expect(audits).toHaveLength(1);
    expect(audits[0]!.diff).toMatchObject({ reason });
  });

  it("a payment for org A can never activate org B", async () => {
    const attemptA = await startCheckout(owner, orgA);
    const attemptB = await startCheckout(otherOwner, orgB);

    // Tampered metadata pointing at B on A's invoice is rejected for A.
    const forged = sim.pay(attemptA.providerInvoiceId!, {
      metadata: {
        attemptId: attemptB.id,
        referenceId: orgB,
        variantId: "sar-month",
      },
    });
    await webhook(forged.id);
    expect((await attemptById(attemptA.id)).status).toBe("rejected");
    expect((await attemptById(attemptB.id)).status).toBe("pending");
    expect(await subscriptionsOf(orgB)).toHaveLength(0);
    expect(await auditsOf(orgA, "billing.payment.rejected")).not.toHaveLength(
      0,
    );

    // An honest payment of A's next invoice activates A only.
    const nextA = await startCheckout(owner, orgA);
    const paid = sim.pay(nextA.providerInvoiceId!);
    await webhook(paid.id);
    expect((await attemptById(nextA.id)).status).toBe("paid");
    expect(await subscriptionsOf(orgB)).toHaveLength(0);
    expect((await attemptById(attemptB.id)).status).toBe("pending");
  });

  it("ignores payments that are not ours", async () => {
    expect((await webhook(crypto.randomUUID())).status).toBe(200);
    const stray = sim.pay(
      (await startCheckout(owner, orgA)).providerInvoiceId!,
      { invoice_id: null },
    );
    expect((await webhook(stray.id)).status).toBe(200);
  });

  it("records a one-time purchase as an order", async () => {
    const referenceId = await createOrg(owner, "once");
    const attempt = await startCheckout(owner, referenceId, "sar-once");
    expect(attempt.interval).toBeNull();
    const payment = sim.pay(attempt.providerInvoiceId!);
    await webhook(payment.id);
    await webhook(payment.id);

    const orders = await db
      .select({ o: order })
      .from(order)
      .innerJoin(customer, eq(customer.id, order.customerId))
      .where(eq(customer.referenceId, referenceId));
    expect(orders).toHaveLength(1);
    expect(orders[0]!.o).toMatchObject({
      externalId: payment.id,
      status: "succeeded",
      store: "moyasar",
    });
    expect(await subscriptionsOf(referenceId)).toHaveLength(0);
  });

  it("lets a later payment pay an invoice after an earlier one was voided", async () => {
    const referenceId = await createOrg(owner, "multi");
    const attempt = await startCheckout(owner, referenceId);
    const voided = sim.pay(attempt.providerInvoiceId!, { status: "voided" });
    await webhook(voided.id, "payment_voided");
    await webhook(voided.id, "payment_voided");
    expect(await auditsOf(referenceId, "billing.payment.voided")).toHaveLength(
      1,
    );

    const paid = sim.pay(attempt.providerInvoiceId!);
    await webhook(paid.id);
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "paid",
      providerPaymentId: paid.id,
    });
    // The earlier payment's late events no longer touch the paid invoice.
    await webhook(voided.id, "payment_voided");
    expect((await attemptById(attempt.id)).status).toBe("paid");
    expect(await subscriptionsOf(referenceId)).toHaveLength(1);
  });

  it("records a refund of the paying payment once; a partial refund seen first still grants", async () => {
    const referenceId = await createOrg(owner, "refund");
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!);
    await webhook(payment.id);
    sim.setPayment(payment.id, { status: "refunded", refunded: 9_900 });
    await webhook(payment.id, "payment_refunded");
    await webhook(payment.id, "payment_refunded");
    expect((await attemptById(attempt.id)).status).toBe("refunded");
    expect(
      await auditsOf(referenceId, "billing.payment.refunded"),
    ).toHaveLength(1);

    // Order independence: paid-then-partially-refunded and a payment first
    // seen partially refunded end in the same state (period kept).
    const partialRef = await createOrg(owner, "partial");
    const partial = await startCheckout(owner, partialRef);
    const p = sim.pay(partial.providerInvoiceId!, { refunded: 100 });
    await webhook(p.id);
    expect(await subscriptionsOf(partialRef)).toHaveLength(1);
    expect(await attemptById(partial.id)).toMatchObject({
      status: "partially_refunded",
      refundedAmount: 100,
    });
  });

  it("does not treat a captured (manual-capture) payment as paid", async () => {
    const referenceId = await createOrg(owner, "capture");
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!, { status: "captured" });
    // A paid event whose re-fetch says captured must not grant.
    await webhook(payment.id, "payment_paid");
    expect((await attemptById(attempt.id)).status).toBe("pending");
    expect(await subscriptionsOf(referenceId)).toHaveLength(0);
  });

  it("never grants when the refunded amount is missing", async () => {
    const referenceId = await createOrg(owner, "norefund");
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!, {
      refunded: undefined,
    });
    await webhook(payment.id);
    expect((await attemptById(attempt.id)).status).toBe("pending");
  });

  it("rolls the activation back when the audit write fails", async () => {
    const referenceId = await createOrg(owner, "auditfail");
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!);
    const request = () =>
      new Request(`${ORIGIN}/api/billing/webhook/moyasar`, {
        method: "POST",
        body: JSON.stringify({
          id: crypto.randomUUID(),
          type: "payment_paid",
          secret_token: SECRET,
          data: { id: payment.id },
        }),
      });

    await expect(
      moyasar.webhookHandler(request(), {
        onPaymentEvent: () => {
          throw new Error("audit store down");
        },
      }),
    ).rejects.toThrow("audit store down");
    expect((await attemptById(attempt.id)).status).toBe("pending");
    expect(await subscriptionsOf(referenceId)).toHaveLength(0);

    // Moyasar's retry then lands normally.
    expect((await webhook(payment.id)).status).toBe(200);
    expect((await attemptById(attempt.id)).status).toBe("paid");
    expect(
      await auditsOf(referenceId, "billing.payment.confirmed"),
    ).toHaveLength(1);
  });

  it("answers webhook verification without touching any payment or logging the code", async () => {
    const info = vi.spyOn(logger, "info");
    const before = sim.requests.length;
    const res = await appRouter.request(
      `${ORIGIN}/api/billing/webhook/moyasar`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: crypto.randomUUID(),
          type: "webhook_verification",
          data: { verification_code: "123456" },
        }),
      },
    );
    expect(res.status).toBe(200);
    expect(sim.requests.length).toBe(before);
    // Off by default: the credential-like code never reaches the logs.
    const logged = info.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain("verification request received");
    expect(logged).not.toContain("123456");
    info.mockRestore();
  });
});

const LEDGER_ORDER = ["confirmed", "refunded", "voided", "failed", "rejected"];

/** Ledger rows in event order (rows of one transaction share createdAt). */
const ledgerOf = async (attemptId: string) =>
  (
    await db
      .select()
      .from(paymentEvent)
      .where(eq(paymentEvent.attemptId, attemptId))
  ).sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      LEDGER_ORDER.indexOf(a.type) - LEDGER_ORDER.indexOf(b.type) ||
      a.refundedTotal - b.refundedTotal,
  );

const entitlementsOf = async (actor: Actor, referenceId: string) => {
  const res = await call(
    actor,
    `/api/billing/entitlements?referenceId=${referenceId}`,
    undefined,
    "GET",
  );
  expect(res.status).toBe(200);
  return (await res.json()) as {
    plan: string;
    billing: { status: string; periodEndsAt: string | null };
  };
};

/** Paid through the webhook; returns the attempt and its payment. */
async function paidPeriod(referenceId: string, variant?: string) {
  const attempt = await startCheckout(owner, referenceId, variant);
  const payment = sim.pay(attempt.providerInvoiceId!);
  expect((await webhook(payment.id)).status).toBe(200);
  expect((await attemptById(attempt.id)).status).toBe("paid");
  return { attempt, payment };
}

describe("moyasar refund lifecycle", () => {
  it("partial then full refund: keeps, then ends the period; ledger has each total once", async () => {
    const referenceId = await createOrg(owner, "pfull");
    const { attempt, payment } = await paidPeriod(referenceId, PREMIUM);
    expect(await entitlementsOf(owner, referenceId)).toMatchObject({
      plan: "starter",
      billing: { status: "active" },
    });

    sim.refund(payment.id, 3_000);
    await webhook(payment.id, "payment_refunded");
    await webhook(payment.id, "payment_refunded");
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "partially_refunded",
      refundedAmount: 3_000,
    });
    expect((await subscriptionsOf(referenceId))[0]!.status).toBe("active");
    expect((await entitlementsOf(owner, referenceId)).plan).toBe("starter");

    sim.refund(payment.id, 16_900);
    await webhook(payment.id, "payment_refunded");
    await webhook(payment.id, "payment_refunded");
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "refunded",
      refundedAmount: 19_900,
    });
    const [sub] = await subscriptionsOf(referenceId);
    expect(sub!.status).toBe("canceled");
    expect(sub!.periodEndsAt.getTime()).toBeLessThanOrEqual(Date.now());

    // Entitlements see the ended period on the very next request.
    const after = await entitlementsOf(owner, referenceId);
    expect(after.plan).toBe("free");
    expect(after.billing.status).toBe("refunded");
    expect(after.billing.periodEndsAt).toBe(sub!.periodEndsAt.toISOString());

    const ledger = await ledgerOf(attempt.id);
    expect(
      ledger.map((e) => [e.type, e.amount, e.refundedTotal, e.periodEffect]),
    ).toEqual([
      ["confirmed", 19_900, 0, "granted"],
      ["refunded", 3_000, 3_000, "none"],
      ["refunded", 16_900, 19_900, "ended"],
    ]);
    expect(ledger.every((e) => e.referenceId === referenceId)).toBe(true);
    expect(
      await auditsOf(referenceId, "billing.payment.refunded"),
    ).toHaveLength(2);

    // Final: a late paid redelivery changes nothing.
    await webhook(payment.id, "payment_paid");
    expect((await attemptById(attempt.id)).status).toBe("refunded");
    expect(await ledgerOf(attempt.id)).toHaveLength(3);
  });

  it("partial refunds reported with status refunded are still partial", async () => {
    const referenceId = await createOrg(owner, "pstatus");
    const { attempt, payment } = await paidPeriod(referenceId);
    sim.refund(payment.id, 900, "refunded");
    await webhook(payment.id, "payment_refunded");
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "partially_refunded",
      refundedAmount: 900,
    });
    expect((await subscriptionsOf(referenceId))[0]!.status).toBe("active");
  });

  it("a void of the paying payment ends the period", async () => {
    const referenceId = await createOrg(owner, "void");
    const { attempt, payment } = await paidPeriod(referenceId, PREMIUM);
    sim.setPayment(payment.id, { status: "voided" });
    await webhook(payment.id, "payment_voided");
    await webhook(payment.id, "payment_voided");
    expect((await attemptById(attempt.id)).status).toBe("voided");
    expect((await subscriptionsOf(referenceId))[0]!.status).toBe("canceled");
    expect((await entitlementsOf(owner, referenceId)).plan).toBe("free");
    expect(
      (await ledgerOf(attempt.id)).map((e) => [e.type, e.periodEffect]),
    ).toEqual([
      ["confirmed", "granted"],
      ["voided", "ended"],
    ]);
    expect(await auditsOf(referenceId, "billing.payment.voided")).toHaveLength(
      1,
    );
  });

  it("refunding an older period's payment does not end the current period", async () => {
    const referenceId = await createOrg(owner, "older");
    const first = await paidPeriod(referenceId, PREMIUM);
    const second = await paidPeriod(referenceId, PREMIUM);

    sim.refund(first.payment.id, 19_900);
    await webhook(first.payment.id, "payment_refunded");
    expect((await attemptById(first.attempt.id)).status).toBe("refunded");
    expect((await attemptById(second.attempt.id)).status).toBe("paid");

    const subs = await subscriptionsOf(referenceId);
    const current = subs.find((s) => s.externalId === second.attempt.id);
    expect(current!.status).toBe("active");
    expect(await entitlementsOf(owner, referenceId)).toMatchObject({
      plan: "starter",
      billing: { status: "active" },
    });
  });

  it("a fully refunded payment seen before paid never grants, and is recorded once", async () => {
    const referenceId = await createOrg(owner, "rfirst");
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!);
    sim.refund(payment.id, 9_900);
    // payment_refunded first, then the late payment_paid, then duplicates.
    await webhook(payment.id, "payment_refunded");
    await webhook(payment.id, "payment_paid");
    await webhook(payment.id, "payment_refunded");
    expect(await subscriptionsOf(referenceId)).toHaveLength(0);
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "failed",
      failureReason: "refunded",
    });
    expect(
      (await ledgerOf(attempt.id)).map((e) => [e.type, e.periodEffect]),
    ).toEqual([
      ["confirmed", "none"],
      ["refunded", "none"],
    ]);
    expect((await entitlementsOf(owner, referenceId)).billing.status).toBe(
      "none",
    );
  });

  it("audits each payment's failure once even when retries interleave (A, B, A)", async () => {
    const referenceId = await createOrg(owner, "aba");
    const attempt = await startCheckout(owner, referenceId);
    const a = sim.pay(attempt.providerInvoiceId!, { status: "failed" });
    const b = sim.pay(attempt.providerInvoiceId!, { status: "failed" });
    await webhook(a.id, "payment_failed");
    await webhook(b.id, "payment_failed");
    await webhook(a.id, "payment_failed");
    expect(await auditsOf(referenceId, "billing.payment.failed")).toHaveLength(
      2,
    );
    expect(await ledgerOf(attempt.id)).toHaveLength(2);
  });

  it("a refund for org A's payment never touches org B", async () => {
    const refA = await createOrg(owner, "xa");
    const refB = await createOrg(otherOwner, "xb");
    const a = await paidPeriod(refA);
    const attemptB = await startCheckout(otherOwner, refB);
    const paidB = sim.pay(attemptB.providerInvoiceId!);
    await webhook(paidB.id);

    sim.refund(a.payment.id, 9_900);
    await webhook(a.payment.id, "payment_refunded");
    expect((await attemptById(a.attempt.id)).status).toBe("refunded");
    expect((await attemptById(attemptB.id)).status).toBe("paid");
    expect((await subscriptionsOf(refB))[0]!.status).toBe("active");
    expect(
      (await ledgerOf(attemptB.id)).every((e) => e.referenceId === refB),
    ).toBe(true);
    // B's billing status is not readable by A's owner.
    const res = await call(
      owner,
      `/api/billing/entitlements?referenceId=${refB}`,
      undefined,
      "GET",
    );
    expect(res.status).toBe(403);
  });

  it("once paid, another payment on the same invoice changes nothing (double capture, then its refund)", async () => {
    const referenceId = await createOrg(owner, "other-pay");
    const { attempt, payment } = await paidPeriod(referenceId);
    const second = sim.pay(attempt.providerInvoiceId!);
    await webhook(second.id);
    sim.refund(second.id, 9_900);
    await webhook(second.id, "payment_refunded");
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "paid",
      providerPaymentId: payment.id,
      refundedAmount: 0,
    });
    expect((await subscriptionsOf(referenceId))[0]!.status).toBe("active");
    const rejected = await auditsOf(referenceId, "billing.payment.rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.diff).toMatchObject({
      reason: "double_payment",
      paymentId: second.id,
    });
    expect(
      await auditsOf(referenceId, "billing.payment.refunded"),
    ).toHaveLength(0);
  });

  it("paid by P1, a refund of P2 on the same invoice changes nothing", async () => {
    const referenceId = await createOrg(owner, "other-refund");
    const attempt = await startCheckout(owner, referenceId);
    const p2 = sim.pay(attempt.providerInvoiceId!, { status: "failed" });
    await webhook(p2.id, "payment_failed");
    const p1 = sim.pay(attempt.providerInvoiceId!);
    await webhook(p1.id);
    sim.setPayment(p2.id, { status: "voided" });
    await webhook(p2.id, "payment_voided");
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "paid",
      providerPaymentId: p1.id,
    });
    expect((await subscriptionsOf(referenceId))[0]!.status).toBe("active");
    const rejected = await auditsOf(referenceId, "billing.payment.rejected");
    expect(rejected.map((a) => (a.diff as { reason: string }).reason)).toEqual([
      "other_payment",
    ]);
  });

  it("a failed or voided payment never blocks a later capture by another payment", async () => {
    const referenceId = await createOrg(owner, "fail-then-pay");
    const attempt = await startCheckout(owner, referenceId);
    const first = sim.pay(attempt.providerInvoiceId!, { status: "failed" });
    await webhook(first.id, "payment_failed");
    const voided = sim.pay(attempt.providerInvoiceId!, { status: "voided" });
    await webhook(voided.id, "payment_voided");
    const paid = sim.pay(attempt.providerInvoiceId!);
    await webhook(paid.id);
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "paid",
      providerPaymentId: paid.id,
    });
    expect(await subscriptionsOf(referenceId)).toHaveLength(1);
  });

  it("a one-time purchase refunded in full stops counting", async () => {
    const referenceId = await createOrg(owner, "oncer");
    const { attempt, payment } = await paidPeriod(referenceId, "sar-once");
    sim.refund(payment.id, 50_000);
    await webhook(payment.id, "payment_refunded");
    expect((await attemptById(attempt.id)).status).toBe("refunded");
    const [row] = await db
      .select({ status: order.status })
      .from(order)
      .where(eq(order.id, (await attemptById(attempt.id)).orderId!));
    expect(row!.status).toBe("refunded");
  });
});

const captured = (refunded: number) =>
  ({ kind: "captured", refunded }) as const;

describe("moyasar lifecycle table", () => {
  const attempt = (
    status: string,
    over: Partial<{ providerPaymentId: string; refundedAmount: number }> = {},
  ) =>
    ({
      status,
      providerPaymentId: "p1",
      failureReason: null,
      refundedAmount: 0,
      ...over,
    }) as Parameters<typeof transition>[0];

  it.each([
    ["paid", 0, "captured"],
    ["paid", 300, "captured"],
    ["paid", 1_000, "refunded"],
    ["refunded", 300, "captured"],
    ["refunded", 1_000, "refunded"],
    ["refunded", undefined, "invalid"],
    ["refunded", 0, "invalid"],
    ["paid", 1_001, "invalid"],
    ["paid", -1, "invalid"],
    ["voided", 0, "voided"],
    ["failed", 0, "failed"],
    ["expired", 0, "failed"],
  ] as const)(
    "classifies %s with refunded=%s as %s",
    (status, refunded, kind) => {
      expect(
        classifyPayment({
          id: "p1",
          status,
          amount: 1_000,
          currency: "SAR",
          refunded,
        })?.kind,
      ).toBe(kind);
    },
  );

  it("ignores states that are not money movements", () => {
    for (const status of ["initiated", "authorized", "captured", "verified"]) {
      expect(
        classifyPayment({
          id: "p",
          status,
          amount: 1,
          currency: "SAR",
          refunded: 0,
        }),
      ).toBeNull();
    }
    expect(
      classifyPayment({ id: "p", status: "paid", amount: 1, currency: "SAR" }),
    ).toEqual({ kind: "invalid" });
    expect(
      transition(attempt("paid"), { kind: "invalid" }, "p1", null),
    ).toBeNull();
    expect(ledgerEventsFor({ kind: "invalid" }, null)).toEqual([
      { type: "rejected", refundedTotal: 0, reason: "refund_amount" },
    ]);
  });

  // Every cell of the state table: current state × observed fact.
  // "-" = no change; otherwise "next/effect".
  const FACTS = {
    c0: [{ kind: "captured", refunded: 0 }, "p1", null],
    cP: [{ kind: "captured", refunded: 300 }, "p1", null],
    rF: [{ kind: "refunded", refunded: 1_000 }, "p1", null],
    vd: [{ kind: "voided" }, "p1", null],
    fl: [{ kind: "failed" }, "p1", null],
    inv: [{ kind: "invalid" }, "p1", null],
    mm: [{ kind: "captured", refunded: 0 }, "p1", "amount"],
    p2: [{ kind: "refunded", refunded: 1_000 }, "p2", null],
    c2: [{ kind: "captured", refunded: 0 }, "p2", null],
  } as const;
  const TABLE: Record<string, Record<keyof typeof FACTS, string>> = {
    pending: {
      c0: "paid/grant",
      cP: "partially_refunded/grant",
      rF: "failed/none",
      vd: "failed/none",
      fl: "failed/none",
      inv: "-",
      mm: "rejected/none",
      p2: "failed/none",
      c2: "paid/grant",
    },
    failed: {
      c0: "paid/grant",
      cP: "partially_refunded/grant",
      rF: "failed/none",
      vd: "failed/none",
      fl: "-",
      inv: "-",
      mm: "rejected/none",
      p2: "failed/none",
      c2: "paid/grant",
    },
    rejected: {
      c0: "paid/grant",
      cP: "partially_refunded/grant",
      rF: "failed/none",
      vd: "failed/none",
      fl: "failed/none",
      inv: "-",
      mm: "-",
      p2: "failed/none",
      c2: "paid/grant",
    },
    expired: {
      c0: "paid/grant",
      cP: "partially_refunded/grant",
      rF: "failed/none",
      vd: "failed/none",
      fl: "-",
      inv: "-",
      mm: "-",
      p2: "failed/none",
      c2: "paid/grant",
    },
    paid: {
      c0: "-",
      cP: "partially_refunded/none",
      rF: "refunded/end",
      vd: "voided/end",
      fl: "-",
      inv: "-",
      mm: "-",
      p2: "-",
      c2: "-",
    },
    partially_refunded: {
      c0: "-",
      cP: "-",
      rF: "refunded/end",
      vd: "voided/end",
      fl: "-",
      inv: "-",
      mm: "-",
      p2: "-",
      c2: "-",
    },
    refunded: {
      c0: "-",
      cP: "-",
      rF: "-",
      vd: "-",
      fl: "-",
      inv: "-",
      mm: "-",
      p2: "-",
      c2: "-",
    },
    voided: {
      c0: "-",
      cP: "-",
      rF: "-",
      vd: "-",
      fl: "-",
      inv: "-",
      mm: "-",
      p2: "-",
      c2: "-",
    },
  };
  it.each(
    Object.entries(TABLE).flatMap(([state, row]) =>
      Object.entries(row).map(([fact, expected]) => [state, fact, expected]),
    ),
  )("%s × %s → %s", (state, fact, expected) => {
    const [facts, paymentId, mismatch] = FACTS[fact as keyof typeof FACTS];
    const current = {
      ...attempt(state),
      failureReason: state === "rejected" ? "amount" : null,
      refundedAmount: state === "partially_refunded" ? 300 : 0,
    } as Parameters<typeof transition>[0];
    const result = transition(current, facts, paymentId, mismatch);
    expect(result ? `${result.next}/${result.effect}` : "-").toBe(expected);
  });

  it("only the paying payment changes a paid attempt (RULE 3)", () => {
    const paid = attempt("paid");
    const captured = { kind: "captured", refunded: 0 } as const;
    expect(otherPaymentReason(paid, captured, "p2")).toBe("double_payment");
    expect(
      otherPaymentReason(paid, { kind: "refunded", refunded: 1_000 }, "p2"),
    ).toBe("double_payment");
    expect(otherPaymentReason(paid, { kind: "voided" }, "p2")).toBe(
      "other_payment",
    );
    expect(
      otherPaymentReason(attempt("refunded"), { kind: "failed" }, "p2"),
    ).toBe("other_payment");
    expect(otherPaymentReason(paid, captured, "p1")).toBeNull();
    for (const unpaid of ["pending", "failed", "rejected", "expired"]) {
      expect(otherPaymentReason(attempt(unpaid), captured, "p2")).toBeNull();
    }
  });

  it("encodes every documented transition", () => {
    const refunded = { kind: "refunded", refunded: 1_000 } as const;

    expect(
      transition(attempt("pending"), captured(0), "p1", null),
    ).toMatchObject({ next: "paid", effect: "grant" });
    expect(
      transition(attempt("expired"), captured(0), "p1", null),
    ).toMatchObject({ next: "paid", effect: "grant" });
    expect(
      transition(attempt("failed"), captured(200), "p2", null),
    ).toMatchObject({
      next: "partially_refunded",
      effect: "grant",
      refundedAmount: 200,
    });
    expect(transition(attempt("pending"), refunded, "p1", null)).toMatchObject({
      next: "failed",
      reason: "refunded",
      effect: "none",
    });
    expect(
      transition(attempt("pending"), { kind: "voided" }, "p1", null),
    ).toMatchObject({ next: "failed", reason: "voided" });
    expect(
      transition(attempt("pending"), captured(0), "p1", "amount"),
    ).toMatchObject({ next: "rejected", reason: "amount" });
    expect(
      transition(attempt("expired"), { kind: "failed" }, "p9", null),
    ).toBeNull();
    // A stored zero is not "already stored" once a real total is re-fetched.
    const refundedFirst = {
      ...attempt("failed"),
      failureReason: "refunded",
    } as Parameters<typeof transition>[0];
    expect(
      transition(
        refundedFirst,
        { kind: "refunded", refunded: 1_000 },
        "p1",
        null,
      ),
    ).toMatchObject({
      next: "failed",
      reason: "refunded",
      refundedAmount: 1_000,
    });
    expect(
      transition(
        { ...refundedFirst, refundedAmount: 1_000 },
        { kind: "refunded", refunded: 1_000 },
        "p1",
        null,
      ),
    ).toBeNull();

    expect(
      transition(attempt("paid"), captured(300), "p1", null),
    ).toMatchObject({
      next: "partially_refunded",
      effect: "none",
      refundedAmount: 300,
    });
    expect(
      transition(
        attempt("partially_refunded", { refundedAmount: 300 }),
        captured(300),
        "p1",
        null,
      ),
    ).toBeNull();
    expect(
      transition(
        attempt("partially_refunded", { refundedAmount: 300 }),
        refunded,
        "p1",
        null,
      ),
    ).toMatchObject({ next: "refunded", effect: "end" });
    expect(
      transition(attempt("paid"), { kind: "voided" }, "p1", null),
    ).toMatchObject({ next: "voided", effect: "end" });
    expect(
      transition(attempt("paid"), { kind: "failed" }, "p1", null),
    ).toBeNull();
    // Another payment on the same invoice never touches the paid period.
    expect(transition(attempt("paid"), refunded, "p2", null)).toBeNull();
    expect(transition(attempt("refunded"), captured(0), "p1", null)).toBeNull();
    expect(transition(attempt("voided"), captured(0), "p1", null)).toBeNull();
  });

  it("derives the same ledger rows whatever the arrival order", () => {
    expect(
      ledgerEventsFor({ kind: "refunded", refunded: 1_000 }, null).map(
        (e) => e.type,
      ),
    ).toEqual(["confirmed", "refunded"]);
    expect(
      ledgerEventsFor({ kind: "captured", refunded: 0 }, null).map(
        (e) => e.type,
      ),
    ).toEqual(["confirmed"]);
    expect(
      ledgerEventsFor({ kind: "captured", refunded: 0 }, "metadata"),
    ).toEqual([{ type: "rejected", refundedTotal: 0, reason: "metadata" }]);
  });
});

/** Makes every row of these tenants due again (simulates time passing). */
const makeDue = (referenceId: string) =>
  db
    .update(paymentAttempt)
    .set({ nextReconcileAt: null })
    .where(eq(paymentAttempt.referenceId, referenceId));

describe("moyasar reconciliation", () => {
  const reconcile = (
    referenceIds: string[],
    options: Parameters<typeof runBillingReconciliation>[0] = {},
  ) =>
    runBillingReconciliation({
      referenceIds,
      pendingAfterMs: 0,
      now: () => new Date(Date.now() + 60_000),
      ...options,
    });

  it("settles a missed payment_paid exactly once, through the webhook's path", async () => {
    const referenceId = await createOrg(owner, "missed");
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!); // no webhook

    const result = await reconcile([referenceId]);
    expect(result).toMatchObject({ claimed: 1, checked: 1, errors: 0 });
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "paid",
      providerPaymentId: payment.id,
    });
    expect(await subscriptionsOf(referenceId)).toHaveLength(1);
    const audits = await auditsOf(referenceId, "billing.payment.confirmed");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "system" });
    expect(audits[0]!.diff).toMatchObject({ source: "reconcile" });

    // Not due again right away; then due again and the late webhook: no-ops.
    expect((await reconcile([referenceId])).claimed).toBe(0);
    await makeDue(referenceId);
    await reconcile([referenceId]);
    expect((await webhook(payment.id)).status).toBe(200);
    expect(await subscriptionsOf(referenceId)).toHaveLength(1);
    expect(
      await auditsOf(referenceId, "billing.payment.confirmed"),
    ).toHaveLength(1);
    expect(await ledgerOf(attempt.id)).toHaveLength(1);
    // No ZATCA_* seller profile in this suite: invoicing is off, so the
    // payment settles and no tax invoice is written.
    expect(
      await db
        .select()
        .from(taxInvoice)
        .where(eq(taxInvoice.referenceId, referenceId)),
    ).toHaveLength(0);
  });

  it("races a late webhook: both run, one activation", async () => {
    const referenceId = await createOrg(owner, "rrace");
    const attempt = await startCheckout(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!);

    // The job holds the attempt lock (paused on its in-lock re-fetch; the
    // job locks its claimed attempt directly, so that is its first read)...
    const paused = sim.pauseNext(`/payments/${payment.id}`);
    const job = reconcile([referenceId]);
    await paused.reached;
    // ...so the webhook gets 409 at once (Moyasar retries it).
    expect((await webhook(payment.id)).status).toBe(409);
    paused.release();
    expect((await job).errors).toBe(0);
    // Moyasar's retry lands after the job committed.
    expect((await webhook(payment.id)).status).toBe(200);

    expect(await subscriptionsOf(referenceId)).toHaveLength(1);
    expect(
      await auditsOf(referenceId, "billing.payment.confirmed"),
    ).toHaveLength(1);

    // The other way round: a webhook holds the lock, the job backs off.
    const other = await createOrg(owner, "rrace2");
    const second = await startCheckout(owner, other);
    const p2 = sim.pay(second.providerInvoiceId!);
    const held = sim.pauseNext(`/payments/${p2.id}`, 1);
    const delivery = webhook(p2.id);
    await held.reached;
    // The claim's SKIP LOCKED passes over the row the webhook holds.
    const skipped = await reconcile([other]).finally(() => held.release());
    expect(skipped.claimed + skipped.busy).toBeLessThanOrEqual(1);
    expect(skipped.checked).toBe(0);
    expect((await delivery).status).toBe(200);
    await makeDue(other);
    await reconcile([other]);
    expect(await subscriptionsOf(other)).toHaveLength(1);
    expect(await auditsOf(other, "billing.payment.confirmed")).toHaveLength(1);
  });

  it("two workers at once never process the same attempt twice", async () => {
    const referenceId = await createOrg(owner, "multi-w");
    const attempts = [];
    for (let i = 0; i < 4; i += 1) {
      const attempt = await startCheckout(owner, referenceId);
      sim.pay(attempt.providerInvoiceId!);
      attempts.push(attempt);
    }
    const before = sim.requests.length;
    const [one, two] = await Promise.all([
      reconcile([referenceId]),
      reconcile([referenceId]),
    ]);
    expect(one.claimed + two.claimed).toBe(4);
    expect(one.busy + two.busy).toBe(0);

    const sent = sim.requests.slice(before);
    for (const attempt of attempts) {
      // One pass per attempt: the job's invoice read + the in-lock re-check.
      expect(
        sent.filter((r) => r.path === `/invoices/${attempt.providerInvoiceId}`),
      ).toHaveLength(2);
      expect((await attemptById(attempt.id)).status).toBe("paid");
    }
    expect(await subscriptionsOf(referenceId)).toHaveLength(4);
    expect(
      await auditsOf(referenceId, "billing.payment.confirmed"),
    ).toHaveLength(4);
  });

  it("catches a dashboard refund whose webhook was missed", async () => {
    const referenceId = await createOrg(owner, "mref");
    const { attempt, payment } = await paidPeriod(referenceId, PREMIUM);
    sim.refund(payment.id, 19_900); // no webhook
    await reconcile([referenceId]);
    expect((await attemptById(attempt.id)).status).toBe("refunded");
    expect((await subscriptionsOf(referenceId))[0]!.status).toBe("canceled");
    expect((await entitlementsOf(owner, referenceId)).plan).toBe("free");
    // A late webhook for it is a no-op.
    await webhook(payment.id, "payment_refunded");
    expect(
      await auditsOf(referenceId, "billing.payment.refunded"),
    ).toHaveLength(1);
  });

  it("expires an unpaid invoice once Moyasar says so; a late capture still pays it", async () => {
    const referenceId = await createOrg(owner, "exp");
    const attempt = await startCheckout(owner, referenceId);
    sim.setInvoice(attempt.providerInvoiceId!, { status: "expired" });
    expect((await reconcile([referenceId])).expired).toBe(1);
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "expired",
      failureReason: "expired",
    });
    expect(await auditsOf(referenceId, "billing.payment.expired")).toHaveLength(
      1,
    );
    // Expired rows are not picked up again.
    await makeDue(referenceId);
    expect((await reconcile([referenceId])).claimed).toBe(0);

    const late = sim.pay(attempt.providerInvoiceId!);
    await webhook(late.id);
    expect((await attemptById(attempt.id)).status).toBe("paid");
    expect(await subscriptionsOf(referenceId)).toHaveLength(1);
  });

  it("an invoice object that is not the attempt's decides nothing (expiry path)", async () => {
    const referenceId = await createOrg(owner, "exp-bind");
    const attempt = await startCheckout(owner, referenceId);
    const other = await startCheckout(owner, referenceId);
    // A's invoice reads as another (expired) invoice.
    sim.setInvoice(attempt.providerInvoiceId!, {
      id: other.providerInvoiceId!,
      status: "expired",
    });
    // A mismatch is scheduled as a failure: no successful check, backoff.
    expect(await reconcile([referenceId])).toMatchObject({
      checked: 1, // the other attempt
      errors: 1,
      expired: 0,
    });
    expect((await attemptById(attempt.id)).reconcileFailures).toBe(1);
    await makeDue(referenceId);
    await reconcile([referenceId]);
    expect((await attemptById(attempt.id)).reconcileFailures).toBe(2);
    expect((await attemptById(attempt.id)).status).toBe("pending");
    expect((await attemptById(other.id)).status).toBe("pending");
    expect(await auditsOf(referenceId, "billing.payment.expired")).toHaveLength(
      0,
    );
    const rejected = await auditsOf(referenceId, "billing.payment.rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ resourceId: attempt.id });
    expect(rejected[0]!.diff).toMatchObject({ reason: "invoice" });
  });

  it("the invoice re-fetched under the lock must be the attempt's too", async () => {
    const referenceId = await createOrg(owner, "exp-bind-lock");
    const attempt = await startCheckout(owner, referenceId);
    sim.setInvoice(attempt.providerInvoiceId!, { status: "expired" });
    // The job's first read is right; the locked re-fetch is someone else's.
    const first = sim.pauseNext(`/invoices/${attempt.providerInvoiceId}`);
    const job = reconcile([referenceId]);
    await first.reached;
    sim.setInvoice(attempt.providerInvoiceId!, { id: crypto.randomUUID() });
    first.release();
    expect(await job).toMatchObject({ checked: 0, errors: 1, expired: 0 });
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "pending",
      reconcileFailures: 1,
    });
    expect(await auditsOf(referenceId, "billing.payment.expired")).toHaveLength(
      0,
    );
    const rejected = await auditsOf(referenceId, "billing.payment.rejected");
    expect(rejected.map((a) => (a.diff as { reason: string }).reason)).toEqual([
      "invoice",
    ]);
  });

  it("an embedded payment status never vetoes expiry; only verified settlement counts", async () => {
    const referenceId = await createOrg(owner, "exp-embed");
    const attempt = await startCheckout(owner, referenceId);
    sim.setInvoice(attempt.providerInvoiceId!, {
      status: "expired",
      // Claims "paid", but Moyasar does not know this payment.
      extraPayments: [{ id: crypto.randomUUID(), status: "paid" }],
    });
    expect((await reconcile([referenceId])).expired).toBe(1);
    expect((await attemptById(attempt.id)).status).toBe("expired");
    expect(await subscriptionsOf(referenceId)).toHaveLength(0);
  });

  it.each([
    ["a capture listed after them pays the invoice; it is never expired", true],
    ["a genuinely expired invoice expires once all are accounted for", false],
  ])(
    "12 failed payments on an expired invoice: %s",
    async (_label, captured) => {
      const referenceId = await createOrg(
        owner,
        `many-${captured ? "paid" : "exp"}`,
      );
      const attempt = await startCheckout(owner, referenceId);
      for (let i = 0; i < 12; i += 1) {
        sim.pay(attempt.providerInvoiceId!, { status: "failed" });
      }
      const paid = captured ? sim.pay(attempt.providerInvoiceId!) : null;
      sim.setInvoice(attempt.providerInvoiceId!, { status: "expired" });

      // First pass: a budget's worth (10) verified, never expired.
      expect(await reconcile([referenceId])).toMatchObject({
        checked: 1,
        expired: 0,
        errors: 0,
      });
      expect((await attemptById(attempt.id)).status).toBe("failed");

      // Next pass: the remaining ids (already-failed ones are not re-fetched).
      await makeDue(referenceId);
      const before = sim.requests.length;
      const second = await reconcile([referenceId]);
      const fetched = sim.requests
        .slice(before)
        .filter((r) => r.path.startsWith("/payments/"));
      expect(fetched).toHaveLength(captured ? 3 : 2);

      if (paid) {
        expect(second.expired).toBe(0);
        expect(await attemptById(attempt.id)).toMatchObject({
          status: "paid",
          providerPaymentId: paid.id,
        });
        expect(await subscriptionsOf(referenceId)).toHaveLength(1);
        expect(
          await auditsOf(referenceId, "billing.payment.expired"),
        ).toHaveLength(0);
      } else {
        expect(second.expired).toBe(1);
        expect((await attemptById(attempt.id)).status).toBe("expired");
        await makeDue(referenceId);
        await reconcile([referenceId]);
        expect(
          await auditsOf(referenceId, "billing.payment.expired"),
        ).toHaveLength(1);
      }
      expect(
        await auditsOf(referenceId, "billing.payment.failed"),
      ).toHaveLength(12);
    },
  );

  it("an identity-rejected payment is fetched again next pass; the invoice never expires on it", async () => {
    const referenceId = await createOrg(owner, "id-skip");
    const attempt = await startCheckout(owner, referenceId);
    const other = await startCheckout(owner, referenceId);
    // A payment of ANOTHER invoice, listed on this one.
    const foreign = sim.pay(other.providerInvoiceId!, { status: "failed" });
    sim.setInvoice(attempt.providerInvoiceId!, {
      status: "expired",
      extraPayments: [{ id: foreign.id, status: "failed" }],
    });
    const fetchesOf = (from: number) =>
      sim.requests
        .slice(from)
        .filter((r) => r.path === `/payments/${foreign.id}`).length;

    for (const pass of [1, 2]) {
      const before = sim.requests.length;
      await makeDue(referenceId);
      expect(await reconcile([referenceId])).toMatchObject({ expired: 0 });
      expect(fetchesOf(before)).toBeGreaterThanOrEqual(1);
      expect(await attemptById(attempt.id)).toMatchObject({
        status: "pending",
        reconcileFailures: pass,
      });
    }
    expect(await auditsOf(referenceId, "billing.payment.expired")).toHaveLength(
      0,
    );
    const rejected = await auditsOf(referenceId, "billing.payment.rejected");
    expect(rejected.map((a) => (a.diff as { reason: string }).reason)).toEqual([
      "invoice",
    ]);
  });

  it("an identity mismatch on the paid-attempt re-check is a failure, not a check", async () => {
    const referenceId = await createOrg(owner, "paid-bind");
    const { attempt } = await paidPeriod(referenceId);
    sim.setInvoice(attempt.providerInvoiceId!, { id: crypto.randomUUID() });
    expect(await reconcile([referenceId])).toMatchObject({
      checked: 0,
      errors: 1,
    });
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "paid",
      reconcileFailures: 1,
    });
    await makeDue(referenceId);
    await reconcile([referenceId]);
    expect((await attemptById(attempt.id)).reconcileFailures).toBe(2);
    expect((await subscriptionsOf(referenceId))[0]!.status).toBe("active");
  });

  it("a mismatched payment never moves an expired attempt (one expired audit)", async () => {
    const referenceId = await createOrg(owner, "exp-mm");
    const attempt = await startCheckout(owner, referenceId);
    sim.setInvoice(attempt.providerInvoiceId!, { status: "expired" });
    await reconcile([referenceId]);
    const wrong = sim.pay(attempt.providerInvoiceId!, { amount: 100 });
    await webhook(wrong.id);
    expect((await attemptById(attempt.id)).status).toBe("expired");
    expect(
      await auditsOf(referenceId, "billing.payment.rejected"),
    ).toHaveLength(1);
    await makeDue(referenceId);
    await reconcile([referenceId]);
    expect(await auditsOf(referenceId, "billing.payment.expired")).toHaveLength(
      1,
    );
  });

  it.each(["refund", "void"] as const)(
    "a %s first seen after expiry is stored on the attempt, once, with no grant",
    async (kind) => {
      const referenceId = await createOrg(owner, `exp-${kind}`);
      const attempt = await startCheckout(owner, referenceId);
      sim.setInvoice(attempt.providerInvoiceId!, { status: "expired" });
      expect((await reconcile([referenceId])).expired).toBe(1);

      const payment = sim.pay(
        attempt.providerInvoiceId!,
        kind === "void" ? { status: "voided" } : {},
      );
      if (kind === "refund") sim.refund(payment.id, 9_900);
      const event = kind === "refund" ? "payment_refunded" : "payment_voided";
      await webhook(payment.id, event);
      await webhook(payment.id, event);

      expect(await attemptById(attempt.id)).toMatchObject({
        status: "failed",
        failureReason: kind === "refund" ? "refunded" : "voided",
        refundedAmount: kind === "refund" ? 9_900 : 0,
        providerPaymentId: payment.id,
      });
      expect(await subscriptionsOf(referenceId)).toHaveLength(0);
      const type = kind === "refund" ? "refunded" : "voided";
      expect(
        (await ledgerOf(attempt.id)).filter((e) => e.type === type),
      ).toHaveLength(1);
      expect(
        await auditsOf(referenceId, `billing.payment.${type}`),
      ).toHaveLength(1);
      // Never expired again.
      await makeDue(referenceId);
      expect((await reconcile([referenceId])).claimed).toBe(0);
      expect(
        await auditsOf(referenceId, "billing.payment.expired"),
      ).toHaveLength(1);
    },
  );

  it("expires by the invoice deadline when the status never flips", async () => {
    const referenceId = await createOrg(owner, "exp2");
    const attempt = await startCheckout(owner, referenceId);
    sim.setInvoice(attempt.providerInvoiceId!, {
      expired_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    });
    expect((await reconcile([referenceId])).expired).toBe(1);
    expect((await attemptById(attempt.id)).status).toBe("expired");

    // Not past the deadline: stays pending.
    const fresh = await startCheckout(owner, referenceId);
    await reconcile([referenceId]);
    expect((await attemptById(fresh.id)).status).toBe("pending");
  });

  it("backs off on Moyasar 5xx and stops the pass on 429", async () => {
    const referenceId = await createOrg(owner, "backoff");
    const a = await startCheckout(owner, referenceId);
    const b = await startCheckout(owner, referenceId);

    sim.failNext("/invoices/", 503, 2);
    const now = Date.now() + 60_000;
    const first = await reconcile([referenceId], { now: () => new Date(now) });
    expect(first).toMatchObject({ claimed: 2, errors: 2, rateLimited: false });
    for (const id of [a.id, b.id]) {
      const row = await attemptById(id);
      expect(row.reconcileFailures).toBe(1);
      expect(row.nextReconcileAt!.getTime()).toBe(now + 5 * 60 * 1000);
    }
    // Not retried before the backoff runs out: no hot loop.
    const before = sim.requests.length;
    expect(
      (await reconcile([referenceId], { now: () => new Date(now) })).claimed,
    ).toBe(0);
    expect(sim.requests.length).toBe(before);

    // After the backoff, a 429 stops the pass; the failure doubles the wait.
    const later = now + 6 * 60 * 1000;
    sim.failNext("/invoices/", 429, 1);
    const second = await reconcile([referenceId], {
      now: () => new Date(later),
    });
    // One row at a time: the 429 stops the pass before the second claim.
    expect(second).toMatchObject({ claimed: 1, errors: 1, rateLimited: true });
    expect(sim.requests.length - before).toBe(1);
    const failed = [await attemptById(a.id), await attemptById(b.id)].find(
      (row) => row.reconcileFailures === 2,
    );
    expect(failed!.nextReconcileAt!.getTime()).toBe(later + 10 * 60 * 1000);

    // Healthy again: settles and resets the failure count.
    const third = await reconcile([referenceId], {
      now: () => new Date(later + 60 * 60 * 1000),
    });
    expect(third.errors).toBe(0);
    expect((await attemptById(a.id)).reconcileFailures).toBe(0);
  });

  it("only touches the tenants it was given and never reads other tenants' rows", async () => {
    const mine = await createOrg(owner, "scope-a");
    const theirs = await createOrg(otherOwner, "scope-b");
    const attemptB = await startCheckout(otherOwner, theirs);
    sim.pay(attemptB.providerInvoiceId!);
    const result = await reconcile([mine]);
    expect(result.claimed).toBe(0);
    expect((await attemptById(attemptB.id)).status).toBe("pending");
  });
  it("re-checks a paid period for as long as it still grants (annual plans)", async () => {
    const referenceId = await createOrg(owner, "annual");
    const { attempt, payment } = await paidPeriod(referenceId, PREMIUM);
    const longAgo = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000);
    await db
      .update(paymentAttempt)
      .set({ paidAt: longAgo, nextReconcileAt: null })
      .where(eq(paymentAttempt.id, attempt.id));
    await db
      .update(subscription)
      .set({ periodEndsAt: new Date(Date.now() + 160 * 24 * 60 * 60 * 1000) })
      .where(eq(subscription.externalId, attempt.id));

    // Nothing new: checked at the slow cadence (weekly) past the first 45 days.
    const now = Date.now() + 60_000;
    expect(
      (await reconcile([referenceId], { now: () => new Date(now) })).checked,
    ).toBe(1);
    expect((await attemptById(attempt.id)).nextReconcileAt!.getTime()).toBe(
      now + 7 * 24 * 60 * 60 * 1000,
    );

    // A refund long after the first 45 days is still caught.
    sim.refund(payment.id, 19_900);
    await makeDue(referenceId);
    await reconcile([referenceId]);
    expect((await attemptById(attempt.id)).status).toBe("refunded");
    expect((await subscriptionsOf(referenceId))[0]!.status).toBe("canceled");
  });

  it("stops re-checking a paid period once its grant has ended", async () => {
    const referenceId = await createOrg(owner, "ended");
    const { attempt } = await paidPeriod(referenceId);
    // Ended past the renewal grace, so no late renewal invoice is issued
    // (that one would be a new attempt to check).
    await db
      .update(subscription)
      .set({ periodEndsAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000) })
      .where(eq(subscription.externalId, attempt.id));
    expect((await reconcile([referenceId])).claimed).toBe(0);
  });

  it("a lease that runs out mid-processing: the stale worker cannot overwrite the new schedule", async () => {
    const referenceId = await createOrg(owner, "lease");
    const attempt = await startCheckout(owner, referenceId);
    sim.pay(attempt.providerInvoiceId!);

    const t = Date.now() + 60_000;
    // Worker A claims at t, then stalls on its first provider call.
    const stalled = sim.pauseNext(`/invoices/${attempt.providerInvoiceId}`);
    const workerA = reconcile([referenceId], { now: () => new Date(t) });
    await stalled.reached;

    // Past A's lease, worker B claims the same row and finishes it.
    const tB = t + 10 * 60 * 1000 + 1000;
    const workerB = await reconcile([referenceId], { now: () => new Date(tB) });
    expect(workerB).toMatchObject({ claimed: 1, checked: 1 });
    const afterB = await attemptById(attempt.id);
    expect(afterB.status).toBe("paid");
    expect(afterB.nextReconcileAt!.getTime()).toBe(tB + 15 * 60 * 1000);
    expect(afterB.reconcileClaim).toBeNull();

    // A finishes late: its settlement is a no-op and its write is fenced.
    stalled.release();
    expect((await workerA).errors).toBe(0);
    const afterA = await attemptById(attempt.id);
    expect(afterA.nextReconcileAt!.getTime()).toBe(
      afterB.nextReconcileAt!.getTime(),
    );
    expect(await subscriptionsOf(referenceId)).toHaveLength(1);
    expect(
      await auditsOf(referenceId, "billing.payment.confirmed"),
    ).toHaveLength(1);
  });

  it("a row reached late in a long pass gets its own full lease", async () => {
    const referenceId = await createOrg(owner, "lease-late");
    const first = await startCheckout(owner, referenceId);
    const second = await startCheckout(owner, referenceId);
    sim.pay(first.providerInvoiceId!);
    sim.pay(second.providerInvoiceId!);

    const t = Date.now() + 60_000;
    const late = t + 11 * 60 * 1000;
    let reads = 0;
    // Worker A: the first claim at t, everything after it 11 minutes later
    // (a slow first row), so the second row is claimed at `late`.
    const clockA = () => new Date(reads++ === 0 ? t : late);
    const stalled = sim.pauseNext(`/invoices/${second.providerInvoiceId}`);
    const workerA = reconcile([referenceId], { now: clockA });
    await stalled.reached;
    expect((await attemptById(second.id)).nextReconcileAt!.getTime()).toBe(
      late + 10 * 60 * 1000,
    );

    // Worker B a minute later: the second row is still leased to A.
    const workerB = await reconcile([referenceId], {
      now: () => new Date(late + 60 * 1000),
    });
    expect(workerB.claimed).toBe(0);

    stalled.release();
    expect(await workerA).toMatchObject({ claimed: 2, checked: 2 });
    const row = await attemptById(second.id);
    expect(row.reconcileClaim).toBeNull();
    // The next check counts from when the row finished.
    expect(row.nextReconcileAt!.getTime()).toBe(late + 15 * 60 * 1000);
    // The first row was claimed at t but finished at `late`: its next check
    // counts from completion, not from the claim.
    expect((await attemptById(first.id)).nextReconcileAt!.getTime()).toBe(
      late + 15 * 60 * 1000,
    );
    expect(await subscriptionsOf(referenceId)).toHaveLength(2);
  });

  it.each([
    ["payment", "refunded"],
    ["invoice", "refunded"],
    ["payment", "initiated"],
    ["invoice", "initiated"],
    ["payment", "authorized"],
    ["invoice", "authorized"],
  ] as const)(
    "a %s-mismatched snapshot (status %s) changes nothing on either attempt and is rejected",
    async (kind, status) => {
      const refA = await createOrg(owner, `bind-${kind}-${status}-a`);
      const refB = await createOrg(otherOwner, `bind-${kind}-${status}-b`);
      const a = await paidPeriod(refA);
      const attemptB = await startCheckout(otherOwner, refB);
      const paidB = sim.pay(attemptB.providerInvoiceId!);
      await webhook(paidB.id);
      const beforeB = await attemptById(attemptB.id);
      const paymentA = a.payment.id; // the sim mutates the object below

      // A's paying payment now reads as B's payment, or as B's invoice.
      sim.setPayment(paymentA, {
        ...(kind === "payment" ? { id: paidB.id } : {}),
        invoice_id: attemptB.providerInvoiceId,
        status,
        refunded: status === "refunded" ? 9_900 : 0,
      });
      // An identity rejection is a failure for scheduling, never a check.
      expect(await reconcile([refA])).toMatchObject({ checked: 0, errors: 1 });

      expect(await attemptById(a.attempt.id)).toMatchObject({
        status: "paid",
        providerPaymentId: paymentA,
      });
      expect((await subscriptionsOf(refA))[0]!.status).toBe("active");
      expect(await attemptById(attemptB.id)).toMatchObject({
        status: beforeB.status,
        providerPaymentId: beforeB.providerPaymentId,
        refundedAmount: beforeB.refundedAmount,
      });
      expect((await subscriptionsOf(refB))[0]!.status).toBe("active");
      const rejected = await auditsOf(refA, "billing.payment.rejected");
      expect(rejected).toHaveLength(1);
      expect(rejected[0]!.diff).toMatchObject({
        reason: kind,
        paymentId: paymentA,
      });
      expect(await auditsOf(refB, "billing.payment.rejected")).toHaveLength(0);
    },
  );
});

describe("moyasar refund amount validation", () => {
  it.each([
    ["missing", undefined],
    ["NaN", Number.NaN],
    ["a string", "500"],
    ["zero", 0],
    ["negative", -5],
    ["above the charge", 9_901],
    ["fractional", 12.5],
  ])(
    "a refunded snapshot with a %s total changes nothing and is rejected",
    async (label, value) => {
      const referenceId = await createOrg(
        owner,
        `bad-${label.replace(/\W/g, "")}`,
      );
      const { attempt, payment } = await paidPeriod(referenceId);
      sim.setPayment(payment.id, {
        status: "refunded",
        refunded: value as number,
      });
      await webhook(payment.id, "payment_refunded");
      await webhook(payment.id, "payment_refunded");
      expect(await attemptById(attempt.id)).toMatchObject({
        status: "paid",
        refundedAmount: 0,
      });
      expect((await subscriptionsOf(referenceId))[0]!.status).toBe("active");
      const rejected = await auditsOf(referenceId, "billing.payment.rejected");
      expect(rejected).toHaveLength(1);
      expect(rejected[0]!.diff).toMatchObject({ reason: "refund_amount" });
      expect(
        await auditsOf(referenceId, "billing.payment.refunded"),
      ).toHaveLength(0);
    },
  );

  it("refund ledger rows are monotonic: a lower total later adds nothing", async () => {
    const referenceId = await createOrg(owner, "mono");
    const { attempt, payment } = await paidPeriod(referenceId);
    // Two refunds between reads land as one row with their sum.
    sim.refund(payment.id, 1_000);
    sim.refund(payment.id, 2_000);
    await webhook(payment.id, "payment_refunded");
    // A stale, lower total read later: no row, no zero delta, no change.
    sim.setPayment(payment.id, { status: "paid", refunded: 2_000 });
    await webhook(payment.id, "payment_refunded");
    const refunds = (await ledgerOf(attempt.id)).filter(
      (e) => e.type === "refunded",
    );
    expect(refunds.map((e) => [e.amount, e.refundedTotal])).toEqual([
      [3_000, 3_000],
    ]);
    expect((await attemptById(attempt.id)).refundedAmount).toBe(3_000);
  });
});

describe("moyasar period arithmetic", () => {
  it.each([
    ["2025-01-31T10:00:00Z", "month", "2025-02-28T10:00:00.000Z"],
    ["2024-01-31T10:00:00Z", "month", "2024-02-29T10:00:00.000Z"],
    ["2025-03-15T00:00:00Z", "month", "2025-04-15T00:00:00.000Z"],
    ["2025-12-31T00:00:00Z", "month", "2026-01-31T00:00:00.000Z"],
    ["2024-02-29T00:00:00Z", "year", "2025-02-28T00:00:00.000Z"],
    ["2025-01-01T00:00:00Z", "week", "2025-01-08T00:00:00.000Z"],
    ["2025-01-31T00:00:00Z", "day", "2025-02-01T00:00:00.000Z"],
  ])("%s + 1 %s = %s", (start, interval, end) => {
    expect(addInterval(new Date(start), interval).toISOString()).toBe(end);
  });
});

const renewalOf = async (subscriptionId: string) =>
  db
    .select()
    .from(paymentAttempt)
    .where(eq(paymentAttempt.renewsSubscriptionId, subscriptionId));

const statusOf = async (referenceId: string, subscriptionId: string) =>
  (await subscriptionsOf(referenceId)).find((s) => s.id === subscriptionId)!
    .status;

describe("moyasar renewal", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const RETURN_URL = `${ORIGIN}/dashboard`;

  const renew = (referenceId: string, now = new Date()) =>
    renewMoyasarSubscriptions({
      returnUrl: RETURN_URL,
      referenceIds: [referenceId],
      now: () => now,
    });

  /** A paid monthly period whose end is moved to `endsAt`. */
  async function periodEndingAt(referenceId: string, endsAt: Date) {
    const paid = await paidPeriod(referenceId);
    const [sub] = await subscriptionsOf(referenceId);
    await db
      .update(subscription)
      .set({ periodEndsAt: endsAt })
      .where(eq(subscription.id, sub!.id));
    return { ...paid, subscriptionId: sub!.id };
  }

  it("issues one SAR invoice for the next period before the current one ends", async () => {
    const referenceId = await createOrg(owner, "renew");
    const endsAt = new Date(Date.now() + DAY);
    const { subscriptionId } = await periodEndingAt(referenceId, endsAt);

    const before = sim.requests.length;
    expect(await renew(referenceId)).toMatchObject({ invoiced: 1 });
    // Idempotent: a second pass (or worker) issues nothing more.
    expect(await renew(referenceId)).toMatchObject({ invoiced: 0 });

    const created = sim.requests
      .slice(before)
      .filter((r) => r.method === "POST" && r.path === "/invoices");
    expect(created).toHaveLength(1);
    expect(created[0]!.body).toMatchObject({
      amount: 9_900,
      currency: "SAR",
      success_url: RETURN_URL,
      back_url: RETURN_URL,
      metadata: { referenceId, variantId: "sar-month" },
    });
    expect(
      new Date(created[0]!.body!.expired_at as string).getTime(),
    ).toBeGreaterThan(endsAt.getTime());

    const renewals = await renewalOf(subscriptionId);
    expect(renewals).toHaveLength(1);
    expect(renewals[0]).toMatchObject({
      status: "pending",
      amount: 9_900,
      currency: "SAR",
      interval: "month",
      variantId: "sar-month",
      referenceId,
    });
    expect(renewals[0]!.providerInvoiceId).toBeTruthy();
  });

  it("does not renew a period far from its end, a refunded one, or one already superseded", async () => {
    const far = await createOrg(owner, "renew-far");
    await periodEndingAt(far, new Date(Date.now() + 20 * DAY));
    expect(await renew(far)).toMatchObject({ invoiced: 0 });

    const refunded = await createOrg(owner, "renew-ref");
    const { payment } = await periodEndingAt(
      refunded,
      new Date(Date.now() + DAY),
    );
    sim.refund(payment.id, 9_900);
    await webhook(payment.id, "payment_refunded");
    expect(await renew(refunded)).toMatchObject({ invoiced: 0 });

    const bought = await createOrg(owner, "renew-sup");
    await periodEndingAt(bought, new Date(Date.now() + DAY));
    // A second, later-ending purchase supersedes the first period.
    await paidPeriod(bought);
    expect(await renew(bought)).toMatchObject({ invoiced: 0 });
  });

  it("an invoice that cannot be created is retried on the next pass", async () => {
    const referenceId = await createOrg(owner, "renew-retry");
    const { subscriptionId } = await periodEndingAt(
      referenceId,
      new Date(Date.now() + DAY),
    );
    sim.failNext("/invoices", 500);
    expect(await renew(referenceId)).toMatchObject({ invoiced: 0, errors: 1 });
    expect(await renewalOf(subscriptionId)).toHaveLength(0);
    expect(await renew(referenceId)).toMatchObject({ invoiced: 1 });
  });

  it("a renewal row abandoned before its invoice was bound is replaced", async () => {
    const referenceId = await createOrg(owner, "renew-stale");
    const { subscriptionId } = await periodEndingAt(
      referenceId,
      new Date(Date.now() + DAY),
    );
    await db.insert(paymentAttempt).values({
      provider: "moyasar",
      referenceId,
      variantId: "sar-month",
      amount: 9_900,
      currency: "SAR",
      interval: "month",
      renewsSubscriptionId: subscriptionId,
      createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    });
    expect(await renew(referenceId)).toMatchObject({ invoiced: 1 });
    const renewals = await renewalOf(subscriptionId);
    expect(renewals).toHaveLength(1);
    expect(renewals[0]!.providerInvoiceId).toBeTruthy();
  });

  it("a paid renewal starts the next period where the current one ends", async () => {
    const referenceId = await createOrg(owner, "renew-paid");
    const endsAt = new Date(Date.now() + DAY);
    const { subscriptionId } = await periodEndingAt(referenceId, endsAt);
    await renew(referenceId);
    const [renewal] = await renewalOf(subscriptionId);

    const payment = sim.pay(renewal!.providerInvoiceId!);
    expect((await webhook(payment.id)).status).toBe(200);

    const after = await attemptById(renewal!.id);
    expect(after.status).toBe("paid");
    const subs = await subscriptionsOf(referenceId);
    expect(subs).toHaveLength(2);
    const next = subs.find((s) => s.id === after.subscriptionId)!;
    expect(next).toMatchObject({ status: "active", variantId: "sar-month" });
    expect(next.periodStartsAt.getTime()).toBe(endsAt.getTime());
    expect(next.periodEndsAt.toISOString()).toBe(
      addInterval(endsAt, "month").toISOString(),
    );
    expect(await statusOf(referenceId, subscriptionId)).toBe("active");
    // The new period is renewed in turn, not the old one again.
    expect(await renew(referenceId)).toMatchObject({ invoiced: 0 });
  });

  it("a failed renewal payment after the period ended moves it to past_due", async () => {
    const referenceId = await createOrg(owner, "renew-fail");
    const { subscriptionId } = await periodEndingAt(
      referenceId,
      new Date(Date.now() + DAY),
    );
    await renew(referenceId);
    const [renewal] = await renewalOf(subscriptionId);

    // Still inside the period: a failed attempt changes nothing yet.
    const early = sim.pay(renewal!.providerInvoiceId!, { status: "failed" });
    await webhook(early.id, "payment_failed");
    expect(await statusOf(referenceId, subscriptionId)).toBe("active");

    await db
      .update(subscription)
      .set({ periodEndsAt: new Date(Date.now() - 60_000) })
      .where(eq(subscription.id, subscriptionId));
    const late = sim.pay(renewal!.providerInvoiceId!, { status: "failed" });
    await webhook(late.id, "payment_failed");
    expect(await statusOf(referenceId, subscriptionId)).toBe("past_due");
    expect((await attemptById(renewal!.id)).status).toBe("failed");
    expect((await entitlementsOf(owner, referenceId)).plan).toBe("free");

    // Paying the same invoice later starts a fresh period from now.
    const paidAt = Date.now();
    const paid = sim.pay(renewal!.providerInvoiceId!);
    await webhook(paid.id);
    const next = (await subscriptionsOf(referenceId)).find(
      (s) => s.id !== subscriptionId,
    )!;
    expect(next.status).toBe("active");
    expect(next.periodStartsAt.getTime()).toBeGreaterThanOrEqual(
      paidAt - 1_000,
    );
    // The debt is settled: the lapsed period is no longer past_due.
    expect(await statusOf(referenceId, subscriptionId)).toBe("active");
  });

  it("an ended period with an unpaid renewal invoice is marked past_due by the pass", async () => {
    const referenceId = await createOrg(owner, "renew-lapse");
    const endsAt = new Date(Date.now() + DAY);
    const { subscriptionId } = await periodEndingAt(referenceId, endsAt);
    await renew(referenceId);

    // Before the end: still active.
    expect(await renew(referenceId)).toMatchObject({ pastDue: 0 });
    const later = new Date(endsAt.getTime() + 60_000);
    expect(await renew(referenceId, later)).toMatchObject({ pastDue: 1 });
    expect(await renew(referenceId, later)).toMatchObject({ pastDue: 0 });
    expect(await statusOf(referenceId, subscriptionId)).toBe("past_due");
  });

  describe("unpaid renewal downgrade (#378)", () => {
    /** A pass at `at` that records every notice it sends. */
    const passAt = async (referenceId: string, at: Date) => {
      const warnings: RenewalDunningNotice[] = [];
      const downgrades: RenewalDowngradeNotice[] = [];
      const result = await renewMoyasarSubscriptions({
        returnUrl: RETURN_URL,
        referenceIds: [referenceId],
        now: () => at,
        onDowngradeWarning: (notice) => {
          warnings.push(notice);
          return Promise.resolve();
        },
        onDowngrade: (notice) => {
          downgrades.push(notice);
          return Promise.resolve();
        },
      });
      return { result, warnings, downgrades };
    };

    /** An issued renewal for a period ending at `endsAt`, then lapsed. */
    async function lapsedRenewal(label: string) {
      const referenceId = await createOrg(owner, label);
      const endsAt = new Date(Date.now() + DAY);
      const { subscriptionId } = await periodEndingAt(referenceId, endsAt);
      await renew(referenceId);
      const [renewal] = await renewalOf(subscriptionId);
      // Day 0: the pass that moves it to past_due sends the first notice.
      const lapse = await passAt(
        referenceId,
        new Date(endsAt.getTime() + 60_000),
      );
      expect(await statusOf(referenceId, subscriptionId)).toBe("past_due");
      return { referenceId, endsAt, subscriptionId, renewal: renewal!, lapse };
    }

    it("keeps the renewal invoice payable for the whole 7-day grace", async () => {
      const { endsAt, renewal } = await lapsedRenewal("lapse-grace");
      const invoice = sim.invoices.get(renewal.providerInvoiceId!)!;
      expect(new Date(invoice.expired_at!).getTime()).toBe(
        endsAt.getTime() + 7 * DAY,
      );
    });

    it("sends dunning notices on days 0, 3 and 6, once each, before the downgrade", async () => {
      const { referenceId, endsAt, subscriptionId, renewal, lapse } =
        await lapsedRenewal("lapse-warn");
      const at = (days: number, ms = 0) =>
        new Date(endsAt.getTime() + days * DAY + ms);
      const notice = (stage: string) => ({
        referenceId,
        variantId: "sar-month",
        amount: 9_900,
        currency: "SAR",
        periodEndsAt: endsAt,
        downgradesAt: at(7),
        invoiceUrl: renewal.providerInvoiceUrl,
        stage,
      });

      // Day 0: the pass that moved it to past_due; then its re-runs.
      expect(lapse.result).toMatchObject({ pastDue: 1, warned: 1 });
      expect(lapse.warnings).toEqual([notice("first")]);
      expect(lapse.downgrades).toHaveLength(0);
      const day2 = await passAt(referenceId, at(2));
      expect(day2.warnings).toHaveLength(0);

      const day3 = await passAt(referenceId, at(3));
      expect(day3.result).toMatchObject({ warned: 1, downgraded: 0 });
      expect(day3.warnings).toEqual([notice("reminder")]);
      expect((await passAt(referenceId, at(5))).warnings).toHaveLength(0);

      const day6 = await passAt(referenceId, at(6, 60_000));
      expect(day6.result).toMatchObject({ warned: 1, downgraded: 0 });
      expect(day6.warnings).toEqual([notice("final")]);
      expect(day6.downgrades).toHaveLength(0);
      expect(await statusOf(referenceId, subscriptionId)).toBe("past_due");

      // Re-run (another worker, the next pass): no further notice.
      const again = await passAt(referenceId, at(7, -60_000));
      expect(again.result).toMatchObject({ warned: 0, downgraded: 0 });
      expect(again.warnings).toHaveLength(0);
    });

    it("sends only the latest due notice after a missed pass", async () => {
      const { referenceId, endsAt } = await lapsedRenewal("lapse-late");
      // Day 0 ran in `lapsedRenewal`; no pass ran on days 1 to 5.
      const day6 = await passAt(
        referenceId,
        new Date(endsAt.getTime() + 6 * DAY + 60_000),
      );
      expect(day6.warnings.map((n) => n.stage)).toEqual(["final"]);
    });

    it("sends no dunning notice once the renewal is paid", async () => {
      const { referenceId, endsAt, subscriptionId, renewal, lapse } =
        await lapsedRenewal("lapse-dun-paid");
      expect(lapse.warnings).toHaveLength(1);

      const paid = sim.pay(renewal.providerInvoiceId!);
      expect((await webhook(paid.id)).status).toBe(200);
      expect(await statusOf(referenceId, subscriptionId)).toBe("active");

      for (const days of [3, 6]) {
        const pass = await passAt(
          referenceId,
          new Date(endsAt.getTime() + days * DAY + 60_000),
        );
        expect(pass.result).toMatchObject({ warned: 0, downgraded: 0 });
        expect(pass.warnings).toHaveLength(0);
      }
    });

    it("sends no dunning notice for a renewal paid during the pass", async () => {
      const a = await lapsedRenewal("lapse-race-a");
      const b = await lapsedRenewal("lapse-race-b");
      const [first, second] = [a, b].sort(
        (x, y) => x.endsAt.getTime() - y.endsAt.getTime(),
      );
      const warned: string[] = [];
      const result = await renewMoyasarSubscriptions({
        returnUrl: RETURN_URL,
        referenceIds: [first!.referenceId, second!.referenceId],
        now: () => new Date(second!.endsAt.getTime() + 3 * DAY),
        // The first notice's send: the other renewal is paid meanwhile.
        onDowngradeWarning: async (notice) => {
          warned.push(notice.referenceId);
          if (warned.length > 1) return;
          const paid = sim.pay(second!.renewal.providerInvoiceId!);
          expect((await webhook(paid.id)).status).toBe(200);
        },
      });
      expect(warned).toEqual([first!.referenceId]);
      expect(result).toMatchObject({ warned: 1 });
    });

    it("downgrades to Free 7 days after the period end and cancels the open invoice", async () => {
      const { referenceId, endsAt, subscriptionId, renewal } =
        await lapsedRenewal("lapse-down");
      const invoiceId = renewal.providerInvoiceId!;

      // Just before day 7: still past_due, the invoice still payable.
      const before = await passAt(
        referenceId,
        new Date(endsAt.getTime() + 7 * DAY - 60_000),
      );
      expect(before.result).toMatchObject({ downgraded: 0 });
      expect(sim.invoices.get(invoiceId)!.status).toBe("initiated");

      const at = new Date(endsAt.getTime() + 7 * DAY);
      const down = await passAt(referenceId, at);
      expect(down.result).toMatchObject({ downgraded: 1, errors: 0 });
      expect(down.downgrades).toEqual([
        {
          referenceId,
          variantId: "sar-month",
          amount: 9_900,
          currency: "SAR",
          periodEndsAt: endsAt,
          downgradesAt: at,
          invoiceUrl: renewal.providerInvoiceUrl,
        },
      ]);
      expect(await statusOf(referenceId, subscriptionId)).toBe("canceled");
      expect((await entitlementsOf(owner, referenceId)).plan).toBe("free");

      // The open invoice can no longer be paid: canceled at Moyasar, expired
      // locally, and no "Pay renewal" link any more.
      expect(sim.invoices.get(invoiceId)!.status).toBe("canceled");
      expect(await attemptById(renewal.id)).toMatchObject({
        status: "expired",
        failureReason: "canceled",
      });
      expect(await renewalLinkOf(referenceId)).toBeNull();

      // Idempotent: a re-run downgrades, cancels and emails nothing more.
      const cancels = () =>
        sim.requests.filter(
          (r) =>
            r.method === "PUT" && r.path === `/invoices/${invoiceId}/cancel`,
        ).length;
      const canceled = cancels();
      const again = await passAt(referenceId, new Date(at.getTime() + DAY));
      expect(again.result).toMatchObject({ downgraded: 0, warned: 0 });
      expect(again.downgrades).toHaveLength(0);
      expect(cancels()).toBe(canceled);
      expect(await statusOf(referenceId, subscriptionId)).toBe("canceled");
    });

    it("does not downgrade a renewal paid inside the grace", async () => {
      const { referenceId, endsAt, subscriptionId, renewal } =
        await lapsedRenewal("lapse-paid");
      const paid = sim.pay(renewal.providerInvoiceId!);
      expect((await webhook(paid.id)).status).toBe(200);

      const down = await passAt(
        referenceId,
        new Date(endsAt.getTime() + 8 * DAY),
      );
      expect(down.result).toMatchObject({ downgraded: 0, warned: 0 });
      expect(down.downgrades).toHaveLength(0);
      expect(await statusOf(referenceId, subscriptionId)).toBe("active");
      expect(sim.invoices.get(renewal.providerInvoiceId!)!.status).not.toBe(
        "canceled",
      );
      expect((await attemptById(renewal.id)).status).toBe("paid");
    });

    it("retries the downgrade when the invoice cannot be canceled yet", async () => {
      const { referenceId, endsAt, subscriptionId, renewal } =
        await lapsedRenewal("lapse-retry");
      const at = new Date(endsAt.getTime() + 7 * DAY);
      sim.failNext(`/invoices/${renewal.providerInvoiceId!}/cancel`, 500);
      const failed = await passAt(referenceId, at);
      expect(failed.result).toMatchObject({ downgraded: 0, errors: 1 });
      // Still payable, so not downgraded yet.
      expect(await statusOf(referenceId, subscriptionId)).toBe("past_due");

      const retried = await passAt(referenceId, at);
      expect(retried.result).toMatchObject({ downgraded: 1 });
      expect(await statusOf(referenceId, subscriptionId)).toBe("canceled");
    });

    it("downgrades when the invoice's payment was refunded before its capture was seen", async () => {
      const { referenceId, endsAt, subscriptionId, renewal } =
        await lapsedRenewal("lapse-refunded");
      const invoiceId = renewal.providerInvoiceId!;
      const payment = sim.pay(invoiceId);
      sim.setPayment(payment.id, { status: "refunded", refunded: 9_900 });
      expect((await webhook(payment.id, "payment_refunded")).status).toBe(200);
      expect(await attemptById(renewal.id)).toMatchObject({
        status: "failed",
        failureReason: "refunded",
      });
      expect(sim.invoices.get(invoiceId)!.status).toBe("paid");

      const at = new Date(endsAt.getTime() + 7 * DAY);
      const down = await passAt(referenceId, at);
      expect(down.result).toMatchObject({ downgraded: 1, errors: 0 });
      expect(down.downgrades).toHaveLength(1);
      expect(await statusOf(referenceId, subscriptionId)).toBe("canceled");
      expect((await entitlementsOf(owner, referenceId)).plan).toBe("free");
      expect(await renewalLinkOf(referenceId)).toBeNull();
      // The recorded refund is kept, not overwritten by the downgrade.
      expect(await attemptById(renewal.id)).toMatchObject({
        status: "failed",
        failureReason: "refunded",
      });

      const again = await passAt(referenceId, new Date(at.getTime() + DAY));
      expect(again.result).toMatchObject({ downgraded: 0, errors: 0 });
    });

    it("leaves a paid invoice whose capture is not applied yet to the webhook", async () => {
      const { referenceId, endsAt, subscriptionId, renewal } =
        await lapsedRenewal("lapse-unseen");
      const payment = sim.pay(renewal.providerInvoiceId!);

      const down = await passAt(
        referenceId,
        new Date(endsAt.getTime() + 7 * DAY),
      );
      expect(down.result).toMatchObject({ downgraded: 0, errors: 0 });
      expect(await statusOf(referenceId, subscriptionId)).toBe("past_due");

      expect((await webhook(payment.id)).status).toBe(200);
      expect(await statusOf(referenceId, subscriptionId)).toBe("active");
      expect((await attemptById(renewal.id)).status).toBe("paid");
    });

    it("downgrades when the invoice is closed in a status that cannot be canceled", async () => {
      const { referenceId, endsAt, subscriptionId, renewal } =
        await lapsedRenewal("lapse-voided");
      const invoiceId = renewal.providerInvoiceId!;
      sim.setInvoice(invoiceId, { status: "voided" });
      sim.failNext(`/invoices/${invoiceId}/cancel`, 400);

      const down = await passAt(
        referenceId,
        new Date(endsAt.getTime() + 7 * DAY),
      );
      expect(down.result).toMatchObject({ downgraded: 1, errors: 0 });
      expect(await statusOf(referenceId, subscriptionId)).toBe("canceled");
      expect(await renewalLinkOf(referenceId)).toBeNull();
    });

    it("the worker emails the owner each dunning notice and the downgrade", async () => {
      const referenceId = await createOrg(owner, "lapse-mail");
      const endsAt = new Date(Date.now() + DAY);
      await periodEndingAt(referenceId, endsAt);
      await renew(referenceId);
      const { notifyDowngradeWarning, notifyDowngrade } =
        await import("../modules/billing/renewal-downgrade");
      const sent: { to: string; template: string; variables: object }[] = [];
      const deps = {
        isConfigured: () => true,
        send: (email: { to: string; template: string; variables: object }) => {
          sent.push(email);
          return Promise.resolve();
        },
      };
      const pass = (at: Date) =>
        renewMoyasarSubscriptions({
          returnUrl: RETURN_URL,
          referenceIds: [referenceId],
          now: () => at,
          onDowngradeWarning: (notice) => notifyDowngradeWarning(notice, deps),
          onDowngrade: (notice) => notifyDowngrade(notice, deps),
        });
      for (const days of [0, 3, 6, 7]) {
        await pass(new Date(endsAt.getTime() + days * DAY + 60_000));
      }

      const [ownerRow] = await db
        .select({ email: user.email })
        .from(user)
        .where(eq(user.id, owner.id));
      const billingUrl = new URL(
        `/dashboard/moy-lapse-mail-${RUN_ID}/settings/billing`,
        process.env.URL,
      ).toString();
      expect(sent.map((e) => [e.to, e.template])).toEqual([
        [ownerRow!.email, "renewal-overdue"],
        [ownerRow!.email, "renewal-overdue"],
        [ownerRow!.email, "renewal-overdue"],
        [ownerRow!.email, "plan-downgraded"],
      ]);
      expect(
        sent.slice(0, 3).map((e) => (e.variables as { stage: string }).stage),
      ).toEqual(["first", "reminder", "final"]);
      expect(sent[0]!.variables).toMatchObject({ url: billingUrl });
      expect((sent[0]!.variables as Record<string, string>).amount).toContain(
        "99.00",
      );
      expect(sent[3]!.variables).toMatchObject({ url: billingUrl });
    });
  });

  const renewalLinkOf = async (referenceId: string) => {
    const res = await call(
      owner,
      `/api/billing/entitlements?referenceId=${referenceId}`,
      undefined,
      "GET",
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { renewal: unknown }).renewal;
  };

  it("gives the customer the renewal invoice link on the billing API", async () => {
    const referenceId = await createOrg(owner, "renew-link");
    const endsAt = new Date(Date.now() + DAY);
    const { subscriptionId } = await periodEndingAt(referenceId, endsAt);
    expect(await renewalLinkOf(referenceId)).toBeNull();

    await renew(referenceId);
    const [renewal] = await renewalOf(subscriptionId);
    const url = `https://checkout.moyasar.com/invoices/${renewal!.providerInvoiceId}`;
    expect(renewal!.providerInvoiceUrl).toBe(url);

    expect(await renewalLinkOf(referenceId)).toEqual({
      url,
      amount: 9_900,
      currency: "SAR",
      periodEndsAt: endsAt.toISOString(),
    });

    // Paid: no link any more.
    const payment = sim.pay(renewal!.providerInvoiceId!);
    await webhook(payment.id);
    expect(await renewalLinkOf(referenceId)).toBeNull();
  });

  it("invoices a period that ended without a renewal, within the grace", async () => {
    const referenceId = await createOrg(owner, "renew-late");
    const endsAt = new Date(Date.now() - DAY);
    const { subscriptionId } = await periodEndingAt(referenceId, endsAt);

    const before = sim.requests.length;
    expect(await renew(referenceId)).toMatchObject({ invoiced: 1, pastDue: 1 });
    const created = sim.requests
      .slice(before)
      .find((r) => r.method === "POST" && r.path === "/invoices");
    // Still payable for the whole grace from now.
    expect(
      new Date(created!.body!.expired_at as string).getTime(),
    ).toBeGreaterThan(Date.now() + 2 * DAY);
    expect(await renewalOf(subscriptionId)).toHaveLength(1);
    expect(await statusOf(referenceId, subscriptionId)).toBe("past_due");

    // Past the grace, an old period is not invoiced.
    const old = await createOrg(owner, "renew-old");
    await periodEndingAt(old, new Date(Date.now() - 10 * DAY));
    expect(await renew(old)).toMatchObject({ invoiced: 0 });
  });

  it("issues every due renewal in one pass, past the batch size", async () => {
    const first = await createOrg(owner, "renew-b1");
    const second = await createOrg(owner, "renew-b2");
    await periodEndingAt(first, new Date(Date.now() + DAY));
    await periodEndingAt(second, new Date(Date.now() + DAY));
    expect(
      await renewMoyasarSubscriptions({
        returnUrl: RETURN_URL,
        referenceIds: [first, second],
        batchSize: 1,
      }),
    ).toMatchObject({ invoiced: 2 });
  });

  it("a renewal paid early does not grant access before it starts", async () => {
    const referenceId = await createOrg(owner, "renew-early");
    const { payment } = await paidPeriod(referenceId, PREMIUM);
    const [current] = await subscriptionsOf(referenceId);
    await db
      .update(subscription)
      .set({ periodEndsAt: new Date(Date.now() + DAY) })
      .where(eq(subscription.id, current!.id));
    await renew(referenceId);
    const [renewal] = await renewalOf(current!.id);
    const paid = sim.pay(renewal!.providerInvoiceId!);
    expect((await webhook(paid.id)).status).toBe(200);
    expect((await entitlementsOf(owner, referenceId)).plan).toBe("starter");

    // Refunding the running period ends it; the renewal has not started.
    sim.refund(payment.id, 19_900);
    await webhook(payment.id, "payment_refunded");
    expect((await entitlementsOf(owner, referenceId)).plan).toBe("free");
  });

  it("a checkout while a renewal is open supersedes it: no link, and paying it grants no overlapping period", async () => {
    const referenceId = await createOrg(owner, "renew-superseded");
    const { subscriptionId } = await periodEndingAt(
      referenceId,
      new Date(Date.now() + DAY),
    );
    await renew(referenceId);
    const [renewal] = await renewalOf(subscriptionId);
    expect(await renewalLinkOf(referenceId)).not.toBeNull();

    // The customer buys a new period (an upgrade) instead of renewing.
    await paidPeriod(referenceId, PREMIUM);
    expect(await renewalLinkOf(referenceId)).toBeNull();

    // Paying the stale renewal anyway stacks nothing on the new period.
    const paid = sim.pay(renewal!.providerInvoiceId!);
    expect((await webhook(paid.id)).status).toBe(200);
    expect(await subscriptionsOf(referenceId)).toHaveLength(2);
    expect((await attemptById(renewal!.id)).subscriptionId).toBeNull();
  });

  it("an unpaid renewal is not expired locally before its period ends when Moyasar omits expired_at", async () => {
    const referenceId = await createOrg(owner, "renew-ttl");
    const endsAt = new Date(Date.now() + 3 * DAY);
    const { subscriptionId } = await periodEndingAt(referenceId, endsAt);
    await renew(referenceId);
    const [renewal] = await renewalOf(subscriptionId);
    sim.setInvoice(renewal!.providerInvoiceId!, { expired_at: null });

    const reconcileAt = (at: Date) =>
      runBillingReconciliation({
        referenceIds: [referenceId],
        pendingAfterMs: 0,
        now: () => at,
      });
    // Past the 24h checkout TTL, inside the period: still payable.
    await reconcileAt(new Date(Date.now() + 2 * DAY));
    expect((await attemptById(renewal!.id)).status).toBe("pending");
    expect(await renewalLinkOf(referenceId)).not.toBeNull();

    // Past the period end plus the renewal grace: expired.
    await makeDue(referenceId);
    await reconcileAt(new Date(endsAt.getTime() + 8 * DAY));
    expect((await attemptById(renewal!.id)).status).toBe("expired");
  });

  it("refunding a renewal paid before it starts never ends it before its start", async () => {
    const referenceId = await createOrg(owner, "renew-refund-early");
    const endsAt = new Date(Date.now() + DAY);
    const { subscriptionId } = await periodEndingAt(referenceId, endsAt);
    await renew(referenceId);
    const [renewal] = await renewalOf(subscriptionId);
    const paid = sim.pay(renewal!.providerInvoiceId!);
    expect((await webhook(paid.id)).status).toBe(200);
    const { subscriptionId: nextId } = await attemptById(renewal!.id);

    sim.refund(paid.id, 9_900);
    await webhook(paid.id, "payment_refunded");

    const next = (await subscriptionsOf(referenceId)).find(
      (s) => s.id === nextId,
    )!;
    expect(next.status).toBe("canceled");
    expect(next.periodEndsAt.getTime()).toBeGreaterThanOrEqual(
      next.periodStartsAt.getTime(),
    );
    // The running period is untouched.
    expect(await statusOf(referenceId, subscriptionId)).toBe("active");
  });

  it("paying a new checkout cancels the open renewal invoice at Moyasar", async () => {
    const referenceId = await createOrg(owner, "renew-cancel");
    const { subscriptionId } = await periodEndingAt(
      referenceId,
      new Date(Date.now() + DAY),
    );
    await renew(referenceId);
    const [renewal] = await renewalOf(subscriptionId);
    const invoiceId = renewal!.providerInvoiceId!;

    await paidPeriod(referenceId, PREMIUM);

    expect(sim.invoices.get(invoiceId)!.status).toBe("canceled");
    expect(
      sim.requests.some(
        (r) => r.method === "PUT" && r.path === `/invoices/${invoiceId}/cancel`,
      ),
    ).toBe(true);
  });

  it("a paid renewal cancels no other invoice", async () => {
    const referenceId = await createOrg(owner, "renew-no-cancel");
    const { subscriptionId } = await periodEndingAt(
      referenceId,
      new Date(Date.now() + DAY),
    );
    await renew(referenceId);
    const [renewal] = await renewalOf(subscriptionId);
    const paid = sim.pay(renewal!.providerInvoiceId!);
    const before = sim.requests.length;
    expect((await webhook(paid.id)).status).toBe(200);
    expect(
      sim.requests
        .slice(before)
        .some((r) => r.method === "PUT" && r.path.endsWith("/cancel")),
    ).toBe(false);
  });

  it("a cancel failure at Moyasar never blocks the new period", async () => {
    const referenceId = await createOrg(owner, "renew-cancel-fail");
    const { subscriptionId } = await periodEndingAt(
      referenceId,
      new Date(Date.now() + DAY),
    );
    await renew(referenceId);
    const [renewal] = await renewalOf(subscriptionId);

    sim.failNext(`/invoices/${renewal!.providerInvoiceId!}/cancel`, 500);
    await paidPeriod(referenceId, PREMIUM);
    expect((await entitlementsOf(owner, referenceId)).plan).toBe("starter");
  });

  it("reports a price change on the renewal it applies to, before it is paid", async () => {
    const referenceId = await createOrg(owner, "renew-price");
    const endsAt = new Date(Date.now() + DAY);
    const { attempt, subscriptionId } = await periodEndingAt(
      referenceId,
      endsAt,
    );
    // The period was bought at an older price than the catalog's 9,900.
    await db
      .update(paymentAttempt)
      .set({ amount: 8_900 })
      .where(eq(paymentAttempt.id, attempt.id));

    const notices: unknown[] = [];
    await renewMoyasarSubscriptions({
      returnUrl: RETURN_URL,
      referenceIds: [referenceId],
      onPriceChange: (notice) => {
        notices.push(notice);
        return Promise.resolve();
      },
    });
    const [renewal] = await renewalOf(subscriptionId);
    expect(notices).toEqual([
      {
        referenceId,
        variantId: "sar-month",
        previousAmount: 8_900,
        amount: 9_900,
        currency: "SAR",
        periodEndsAt: endsAt,
        invoiceUrl: renewal!.providerInvoiceUrl,
      },
    ]);
  });

  it("an unchanged price sends no notice, and a failed notice keeps the invoice", async () => {
    const referenceId = await createOrg(owner, "renew-price-same");
    const { attempt, subscriptionId } = await periodEndingAt(
      referenceId,
      new Date(Date.now() + DAY),
    );
    const onPriceChange = vi.fn<() => Promise<void>>(() =>
      Promise.reject(new Error("smtp down")),
    );
    await renewMoyasarSubscriptions({
      returnUrl: RETURN_URL,
      referenceIds: [referenceId],
      onPriceChange,
    });
    expect(onPriceChange).not.toHaveBeenCalled();
    expect(await renewalOf(subscriptionId)).toHaveLength(1);

    const other = await createOrg(owner, "renew-price-fail");
    const second = await periodEndingAt(other, new Date(Date.now() + DAY));
    await db
      .update(paymentAttempt)
      .set({ amount: 8_900 })
      .where(eq(paymentAttempt.id, second.attempt.id));
    expect(
      await renewMoyasarSubscriptions({
        returnUrl: RETURN_URL,
        referenceIds: [other],
        onPriceChange,
      }),
    ).toMatchObject({ invoiced: 1, errors: 0 });
    expect(onPriceChange).toHaveBeenCalledTimes(1);
    expect(attempt.id).not.toBe(second.attempt.id);
  });

  it("the worker emails the workspace owner a price change with its billing page", async () => {
    const referenceId = await createOrg(owner, "renew-price-mail");
    const { attempt } = await periodEndingAt(
      referenceId,
      new Date(Date.now() + DAY),
    );
    await db
      .update(paymentAttempt)
      .set({ amount: 8_900 })
      .where(eq(paymentAttempt.id, attempt.id));
    const sent: { to: string; variables: Record<string, string> }[] = [];
    const { notifyPriceChange } =
      await import("../modules/billing/price-change");
    await renewMoyasarSubscriptions({
      returnUrl: RETURN_URL,
      referenceIds: [referenceId],
      onPriceChange: (notice) =>
        notifyPriceChange(notice, {
          isConfigured: () => true,
          send: (email) => {
            sent.push(email);
            return Promise.resolve();
          },
        }),
    });
    const [ownerRow] = await db
      .select({ email: user.email })
      .from(user)
      .where(eq(user.id, owner.id));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(ownerRow!.email);
    expect(sent[0]!.variables.url).toBe(
      new URL(
        `/dashboard/moy-renew-price-mail-${RUN_ID}/settings/billing`,
        process.env.URL,
      ).toString(),
    );
    expect(sent[0]!.variables.amount).toContain("99.00");
    expect(sent[0]!.variables.previousAmount).toContain("89.00");
  });

  it("the worker's renewal invoice returns the payer to the workspace billing page", async () => {
    const referenceId = await createOrg(owner, "renew-return");
    const { subscriptionId } = await periodEndingAt(
      referenceId,
      new Date(Date.now() + DAY),
    );
    await runBillingReconciliation({ referenceIds: [referenceId] });
    const [renewal] = await renewalOf(subscriptionId);
    const created = sim.requests.find(
      (r) =>
        r.method === "POST" &&
        r.path === "/invoices" &&
        (r.body?.metadata as Record<string, string> | undefined)?.attemptId ===
          renewal!.id,
    );
    const billingPage = new URL(
      `/dashboard/moy-renew-return-${RUN_ID}/settings/billing`,
      process.env.URL,
    ).toString();
    expect(created?.body).toMatchObject({
      success_url: billingPage,
      back_url: billingPage,
    });
  });

  it("runs from the worker's reconciliation pass", async () => {
    const referenceId = await createOrg(owner, "renew-job");
    const { subscriptionId } = await periodEndingAt(
      referenceId,
      new Date(Date.now() + DAY),
    );
    await runBillingReconciliation({ referenceIds: [referenceId] });
    expect(await renewalOf(subscriptionId)).toHaveLength(1);
  });
});

describe("annual plans (#590)", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const RETURN_URL = `${ORIGIN}/dashboard`;
  /** The real Starter annual variant: 10 x the monthly price. */
  const STARTER_YEAR = billingConfig.plans
    .find((plan) => plan.id === "starter")!
    .variants.find((v) => v.model === "recurring" && v.interval === "year")!;
  const STARTER_MONTH = billingConfig.plans
    .find((plan) => plan.id === "starter")!
    .variants.find((v) => v.model === "recurring" && v.interval === "month")!;

  /** A paid annual period whose end is moved to `endsAt`. */
  async function yearEndingAt(referenceId: string, endsAt: Date) {
    const paid = await paidPeriod(referenceId, STARTER_YEAR.id);
    const [sub] = await subscriptionsOf(referenceId);
    await db
      .update(subscription)
      .set({ periodEndsAt: endsAt })
      .where(eq(subscription.id, sub!.id));
    return { ...paid, subscriptionId: sub!.id };
  }

  const passAt = async (referenceId: string, now = new Date()) => {
    const notices: RenewalNotice[] = [];
    const result = await renewMoyasarSubscriptions({
      returnUrl: RETURN_URL,
      referenceIds: [referenceId],
      now: () => now,
      onRenewalNotice: (notice) => {
        notices.push(notice);
        return Promise.resolve();
      },
    });
    return { result, notices };
  };

  it("charges the annual price (10 x monthly) plus VAT for one year", async () => {
    expect(STARTER_YEAR).toMatchObject({ cost: 149_000 });
    expect(STARTER_MONTH).toMatchObject({ cost: 14_900 });
    pricing.vat = true;
    try {
      const referenceId = await createOrg(owner, "year-vat");
      const before = sim.requests.length;
      const { attempt } = await paidPeriod(referenceId, STARTER_YEAR.id);
      const req = sim.requests
        .slice(before)
        .find((r) => r.method === "POST" && r.path === "/invoices");
      // 1,490.00 SAR + 15% VAT = 1,713.50 SAR.
      expect(req!.body).toMatchObject({ amount: 171_350, currency: "SAR" });
      expect(attempt).toMatchObject({ amount: 171_350, interval: "year" });
      const [sub] = await subscriptionsOf(referenceId);
      expect(sub!.periodEndsAt.toISOString()).toBe(
        addInterval(sub!.periodStartsAt, "year").toISOString(),
      );
      expect((await entitlementsOf(owner, referenceId)).plan).toBe("starter");
    } finally {
      pricing.vat = false;
    }
  });

  it("issues the annual renewal 7 days ahead and tells the payer once", async () => {
    const referenceId = await createOrg(owner, "year-notice");
    const endsAt = new Date(Date.now() + 6 * DAY);
    const { subscriptionId } = await yearEndingAt(referenceId, endsAt);

    const first = await passAt(referenceId);
    expect(first.result).toMatchObject({ invoiced: 1, errors: 0 });
    const [renewal] = await renewalOf(subscriptionId);
    expect(renewal).toMatchObject({
      interval: "year",
      variantId: STARTER_YEAR.id,
      amount: 149_000,
    });
    expect(first.notices).toEqual([
      {
        referenceId,
        variantId: STARTER_YEAR.id,
        amount: 149_000,
        currency: "SAR",
        periodEndsAt: endsAt,
        invoiceUrl: renewal!.providerInvoiceUrl,
      },
    ]);
    // Idempotent: a second pass issues and announces nothing more.
    const second = await passAt(referenceId);
    expect(second.result).toMatchObject({ invoiced: 0 });
    expect(second.notices).toHaveLength(0);
  });

  it("keeps the 3-day lead for monthly periods, and a year 8 days out waits", async () => {
    const monthly = await createOrg(owner, "year-monthly");
    const paid = await paidPeriod(monthly);
    const [sub] = await subscriptionsOf(monthly);
    await db
      .update(subscription)
      .set({ periodEndsAt: new Date(Date.now() + 6 * DAY) })
      .where(eq(subscription.id, sub!.id));
    expect(paid.attempt.interval).toBe("month");
    const month = await passAt(monthly);
    expect(month.result).toMatchObject({ invoiced: 0 });

    const early = await createOrg(owner, "year-early");
    await yearEndingAt(early, new Date(Date.now() + 8 * DAY));
    expect((await passAt(early)).result).toMatchObject({ invoiced: 0 });
    // A day later it is inside the 7-day lead.
    expect(
      (await passAt(early, new Date(Date.now() + 1.5 * DAY))).result,
    ).toMatchObject({ invoiced: 1 });
  });

  it("a monthly renewal sends no renewal notice", async () => {
    const referenceId = await createOrg(owner, "year-none");
    await paidPeriod(referenceId);
    const [sub] = await subscriptionsOf(referenceId);
    await db
      .update(subscription)
      .set({ periodEndsAt: new Date(Date.now() + DAY) })
      .where(eq(subscription.id, sub!.id));
    const { result, notices } = await passAt(referenceId);
    expect(result).toMatchObject({ invoiced: 1 });
    expect(notices).toHaveLength(0);
  });

  it("a year renewed late, after it ended, gets no advance notice", async () => {
    const referenceId = await createOrg(owner, "year-late");
    await yearEndingAt(referenceId, new Date(Date.now() - DAY));
    const { result, notices } = await passAt(referenceId);
    expect(result).toMatchObject({ invoiced: 1 });
    expect(notices).toHaveLength(0);
  });

  it("a failed notice is logged and keeps the invoice", async () => {
    const referenceId = await createOrg(owner, "year-fail");
    const { subscriptionId } = await yearEndingAt(
      referenceId,
      new Date(Date.now() + 5 * DAY),
    );
    const onRenewalNotice = vi.fn<() => Promise<void>>(() =>
      Promise.reject(new Error("smtp down")),
    );
    expect(
      await renewMoyasarSubscriptions({
        returnUrl: RETURN_URL,
        referenceIds: [referenceId],
        onRenewalNotice,
      }),
    ).toMatchObject({ invoiced: 1, errors: 0 });
    expect(onRenewalNotice).toHaveBeenCalledTimes(1);
    expect(await renewalOf(subscriptionId)).toHaveLength(1);
  });

  it("the worker emails the billing owner the renewal date and amount", async () => {
    const referenceId = await createOrg(owner, "year-mail");
    await yearEndingAt(referenceId, new Date(Date.now() + 6 * DAY));
    const sent: { to: string; variables: Record<string, string> }[] = [];
    const { notifyRenewalNotice } =
      await import("../modules/billing/renewal-notice");
    await renewMoyasarSubscriptions({
      returnUrl: RETURN_URL,
      referenceIds: [referenceId],
      onRenewalNotice: (notice) =>
        notifyRenewalNotice(notice, {
          isConfigured: () => true,
          send: (email) => {
            sent.push(email);
            return Promise.resolve();
          },
        }),
    });
    const [ownerRow] = await db
      .select({ email: user.email })
      .from(user)
      .where(eq(user.id, owner.id));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(ownerRow!.email);
    expect(sent[0]!.variables.url).toBe(
      new URL(
        `/dashboard/moy-year-mail-${RUN_ID}/settings/billing`,
        process.env.URL,
      ).toString(),
    );
    expect(sent[0]!.variables.amount).toBe("1,490.00 SAR");
    expect(sent[0]!.variables.renewsOn).toBeTruthy();
  });

  it("follows the #141 refund rules: a partial refund keeps the year, a full one ends it", async () => {
    const referenceId = await createOrg(owner, "year-refund");
    const { attempt, payment } = await paidPeriod(referenceId, STARTER_YEAR.id);

    sim.refund(payment.id, 50_000);
    await webhook(payment.id, "payment_refunded");
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "partially_refunded",
      refundedAmount: 50_000,
    });
    expect((await subscriptionsOf(referenceId))[0]!.status).toBe("active");
    expect((await entitlementsOf(owner, referenceId)).plan).toBe("starter");

    sim.refund(payment.id, 99_000);
    await webhook(payment.id, "payment_refunded");
    expect(await attemptById(attempt.id)).toMatchObject({
      status: "refunded",
      refundedAmount: 149_000,
    });
    const [sub] = await subscriptionsOf(referenceId);
    expect(sub!.status).toBe("canceled");
    expect(sub!.periodEndsAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect((await entitlementsOf(owner, referenceId)).plan).toBe("free");
    // A refunded year is never renewed.
    expect((await passAt(referenceId)).result).toMatchObject({ invoiced: 0 });
  });
});
