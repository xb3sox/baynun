import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, desc, eq, inArray } from "@workspace/db";
import {
  customer,
  organization,
  paymentAttempt,
  paymentEvent,
  subscription,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

// Sandbox mode, with no Moyasar key at all: none is needed. Restored after
// the suite so later files in the same worker see the CI env again.
const SAVED_ENV = vi.hoisted(() => {
  const saved = {
    BILLING_PROVIDER: process.env.BILLING_PROVIDER,
    URL: process.env.URL,
    MOYASAR_SECRET_KEY: process.env.MOYASAR_SECRET_KEY,
    MOYASAR_WEBHOOK_SECRET: process.env.MOYASAR_WEBHOOK_SECRET,
  };
  process.env.BILLING_PROVIDER = "sandbox";
  process.env.URL = "http://localhost:3000";
  delete process.env.MOYASAR_SECRET_KEY;
  delete process.env.MOYASAR_WEBHOOK_SECRET;
  return saved;
});

// Give the suite its own server-side price (pre-VAT, like the catalog).
vi.mock("@workspace/billing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@workspace/billing")>();
  const sarMonth = {
    id: "sar-month",
    type: "flat",
    custom: false,
    hidden: false,
    cost: 9_900,
    currency: "sar",
    model: "recurring",
    interval: "month",
  };
  return {
    ...actual,
    // Founding-50 seats are global; founding-checkout.test.ts owns them.
    FOUNDING_OFFER: { ...actual.FOUNDING_OFFER, stores: 0 },
    // Plan checkout ships off (`PAID_CHECKOUT_ENABLED`); this suite buys plans.
    PAID_CHECKOUT_ENABLED: true,
    findVariantById: (id: string) =>
      id === sarMonth.id
        ? (sarMonth as unknown as ReturnType<typeof actual.findVariantById>)
        : actual.findVariantById(id),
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
const { renewMoyasarSubscriptions, reconcileMoyasarPayments } =
  await import("@workspace/billing-web/moyasar");

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];
const redirect = {
  success: `${ORIGIN}/billing/success`,
  cancel: `${ORIGIN}/billing/cancel`,
};

/** Every outbound request; none may reach Moyasar. */
const outbound: string[] = [];
const realFetch = globalThis.fetch;
const guardedFetch = (input: string | URL | Request, init?: RequestInit) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  outbound.push(url);
  if (url.includes("moyasar.com")) {
    return Promise.reject(new Error(`sandbox called Moyasar: ${url}`));
  }
  return realFetch(input, init);
};
const moyasarCalls = () => outbound.filter((u) => u.includes("moyasar.com"));

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `sandbox-${label}-${RUN_ID}@example.com`;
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
  return { id: signUp.user.id, cookie };
}

const call = (actor: Actor, path: string, body: unknown) =>
  appRouter.request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      cookie: actor.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

async function createOrg(owner: Actor, label: string) {
  const slug = `sbx-${label}-${RUN_ID}`;
  const res = await call(owner, "/api/auth/organization/create", {
    name: slug,
    slug,
  });
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  return id;
}

/** Checkout through the API; returns the hosted (sandbox) invoice URL. */
async function checkout(actor: Actor, referenceId: string, variant: string) {
  const res = await call(actor, "/api/billing/checkout", {
    variant: { id: variant },
    referenceId,
    // 99 SAR and VAT; a top-up pack sends none.
    ...(variant === "sar-month" && { shownTotal: 11_385 }),
    redirect,
  });
  expect(res.status).toBe(200);
  const { url } = (await res.json()) as { url: string };
  const [attempt] = await db
    .select()
    .from(paymentAttempt)
    .where(eq(paymentAttempt.referenceId, referenceId))
    .orderBy(desc(paymentAttempt.createdAt))
    .limit(1);
  return { url, attempt: attempt! };
}

const page = async (url: string) => appRouter.request(url);

/** What the page's form posts: the payer's choice plus its return URLs. */
const pay = (url: string, outcome: string) => {
  const target = new URL(url);
  const form = new URLSearchParams({
    outcome,
    success: target.searchParams.get("success") ?? "",
    back: target.searchParams.get("back") ?? "",
  });
  return appRouter.request(`${target.origin}${target.pathname}/pay`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });
};

const attemptById = async (id: string) =>
  (await db.select().from(paymentAttempt).where(eq(paymentAttempt.id, id)))[0]!;

const subscriptionsOf = async (referenceId: string) =>
  db
    .select({ sub: subscription })
    .from(subscription)
    .innerJoin(customer, eq(customer.id, subscription.customerId))
    .where(eq(customer.referenceId, referenceId))
    .then((rows) => rows.map((row) => row.sub));

let owner: Actor;

beforeAll(async () => {
  vi.stubGlobal("fetch", guardedFetch);
  owner = await signIn("owner");
}, 60_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  for (const [name, value] of Object.entries(SAVED_ENV)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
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

describe("billing sandbox (BILLING_PROVIDER=sandbox)", () => {
  it("checkout opens a sandbox invoice; paying it activates the plan like a Moyasar webhook", async () => {
    const referenceId = await createOrg(owner, "checkout");
    const { url, attempt } = await checkout(owner, referenceId, "sar-month");

    expect(url).toBe(
      `${ORIGIN}/api/billing/sandbox/invoices/sbx_inv_${attempt.id}?${new URLSearchParams(
        { success: redirect.success, back: redirect.cancel },
      ).toString()}`,
    );
    expect(attempt).toMatchObject({
      provider: "moyasar",
      status: "pending",
      amount: 11_385, // 99 SAR + 15% VAT
      currency: "SAR",
      providerInvoiceId: `sbx_inv_${attempt.id}`,
    });

    const view = await page(url);
    expect(view.status).toBe(200);
    const body = await view.text();
    expect(body).toContain("113.85 SAR");
    expect(body).toContain('value="paid"');
    expect(body).toContain('value="failed"');

    const paid = await pay(url, "paid");
    expect(paid.status).toBe(303);
    expect(paid.headers.get("location")).toBe(redirect.success);

    const settled = await attemptById(attempt.id);
    expect(settled).toMatchObject({
      status: "paid",
      providerPaymentId: `sbx_pay_paid_${attempt.id}`,
    });
    const [period] = await subscriptionsOf(referenceId);
    expect(period).toMatchObject({ status: "active", store: "moyasar" });
    const ledger = await db
      .select()
      .from(paymentEvent)
      .where(eq(paymentEvent.attemptId, attempt.id));
    expect(ledger.map((row) => row.type)).toEqual(["confirmed"]);

    // A paid invoice is closed: paying again changes nothing.
    expect((await pay(url, "paid")).status).toBe(409);
    expect(await page(url).then((r) => r.text())).not.toContain('value="paid"');
    // Reconciliation reads the same state back, still without Moyasar.
    expect(
      await reconcileMoyasarPayments({ referenceIds: [referenceId] }),
    ).toMatchObject({ errors: 0, rateLimited: false });
    expect((await attemptById(attempt.id)).status).toBe("paid");
    expect(moyasarCalls()).toEqual([]);
  });

  it("a failed payment leaves the invoice open to pay again", async () => {
    const referenceId = await createOrg(owner, "fail");
    const { url, attempt } = await checkout(owner, referenceId, "sar-month");

    const failed = await pay(url, "failed");
    expect(failed.status).toBe(303);
    const back = new URL(failed.headers.get("location")!);
    expect(back.pathname).toBe(
      `/api/billing/sandbox/invoices/sbx_inv_${attempt.id}`,
    );
    expect((await attemptById(attempt.id)).status).toBe("failed");
    expect(await subscriptionsOf(referenceId)).toEqual([]);

    expect((await pay(back.href, "paid")).status).toBe(303);
    expect((await attemptById(attempt.id)).status).toBe("paid");
    expect(moyasarCalls()).toEqual([]);
  });

  it("covers top-up packs", async () => {
    const referenceId = await createOrg(owner, "topup");
    const { url, attempt } = await checkout(owner, referenceId, "topup-1000");
    expect(attempt).toMatchObject({ amount: 4_900, interval: null });

    expect((await pay(url, "paid")).status).toBe(303);
    expect((await attemptById(attempt.id)).status).toBe("paid");
    expect(moyasarCalls()).toEqual([]);
  });

  it("covers renewal invoices: unpaid moves the period to past_due, paid renews it", async () => {
    const referenceId = await createOrg(owner, "renew");
    const first = await checkout(owner, referenceId, "sar-month");
    await pay(first.url, "paid");
    const [current] = await subscriptionsOf(referenceId);
    // The period already ended: the renewal invoice is late.
    await db
      .update(subscription)
      .set({ periodEndsAt: new Date(Date.now() - 60_000) })
      .where(eq(subscription.id, current!.id));

    expect(
      await renewMoyasarSubscriptions({
        returnUrl: `${ORIGIN}/dashboard`,
        referenceIds: [referenceId],
      }),
    ).toMatchObject({ invoiced: 1 });
    const [renewal] = await db
      .select()
      .from(paymentAttempt)
      .where(eq(paymentAttempt.renewsSubscriptionId, current!.id));
    expect(renewal!.providerInvoiceUrl).toContain(
      `/api/billing/sandbox/invoices/sbx_inv_${renewal!.id}?`,
    );

    expect((await pay(renewal!.providerInvoiceUrl!, "failed")).status).toBe(
      303,
    );
    expect((await attemptById(renewal!.id)).status).toBe("failed");
    const [lapsed] = await db
      .select()
      .from(subscription)
      .where(eq(subscription.id, current!.id));
    expect(lapsed!.status).toBe("past_due");

    const paid = await pay(renewal!.providerInvoiceUrl!, "paid");
    expect(paid.headers.get("location")).toBe(`${ORIGIN}/dashboard`);
    expect((await attemptById(renewal!.id)).status).toBe("paid");
    expect(moyasarCalls()).toEqual([]);
  });

  it("never redirects off-site", async () => {
    const referenceId = await createOrg(owner, "redirect");
    const { attempt } = await checkout(owner, referenceId, "sar-month");
    const url = `${ORIGIN}/api/billing/sandbox/invoices/sbx_inv_${attempt.id}?success=${encodeURIComponent("https://evil.example/x")}`;
    expect((await page(url).then((r) => r.text())).includes("evil")).toBe(
      false,
    );
    const paid = await pay(url, "paid");
    expect(paid.headers.get("location")).toBe(`${ORIGIN}/`);
  });

  it("unknown invoices are 404, bad forms 400, and webhooks still need the secret", async () => {
    expect(
      (await page(`${ORIGIN}/api/billing/sandbox/invoices/sbx_inv_nope`))
        .status,
    ).toBe(404);
    expect(
      (await pay(`${ORIGIN}/api/billing/sandbox/invoices/sbx_inv_nope`, "paid"))
        .status,
    ).toBe(404);
    const referenceId = await createOrg(owner, "badform");
    const { url, attempt } = await checkout(owner, referenceId, "sar-month");
    expect((await pay(url, "refunded")).status).toBe(400);
    expect((await attemptById(attempt.id)).status).toBe("pending");

    const hook = await appRouter.request(
      `${ORIGIN}/api/billing/webhook/moyasar`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "x", type: "payment_paid", data: {} }),
      },
    );
    expect(hook.status).toBe(503);
  });

  it("runs in a production build for a local run (the E2E suite)", async () => {
    const referenceId = await createOrg(owner, "local-prod");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ALLOW_LOCAL_PRODUCTION", "true");
    try {
      const { url, attempt } = await checkout(owner, referenceId, "sar-month");
      expect((await page(url)).status).toBe(200);
      expect((await pay(url, "paid")).status).toBe(303);
      expect((await attemptById(attempt.id)).status).toBe("paid");
      expect(moyasarCalls()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses to run in production outside a local run", async () => {
    const referenceId = await createOrg(owner, "prod");
    const { url, attempt } = await checkout(owner, referenceId, "sar-month");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ALLOW_LOCAL_PRODUCTION", "true");
    vi.stubEnv("URL", "https://app.baynun.example");
    try {
      expect((await page(url)).status).toBe(500);
      expect((await pay(url, "paid")).status).toBe(500);
    } finally {
      vi.unstubAllEnvs();
    }
    expect((await attemptById(attempt.id)).status).toBe("pending");
    const events = await db
      .select()
      .from(paymentEvent)
      .where(and(eq(paymentEvent.attemptId, attempt.id)));
    expect(events).toEqual([]);
  });
});
