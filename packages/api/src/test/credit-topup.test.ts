/**
 * Issue #412: a one-off top-up pack bought through Moyasar adds message
 * credits exactly once (webhook redelivery and reconciliation add nothing),
 * extends the monthly allowance, and a refund takes the credits back.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { config as billingConfig } from "@workspace/billing";
import { desc, eq, inArray } from "@workspace/db";
import {
  customer,
  messageCredit,
  organization,
  paymentAttempt,
  paymentEvent,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { createMoyasarSimulator } from "./moyasar-simulator";

const SECRET = vi.hoisted(() => {
  const secret = "whsec_test_moyasar_topup_0123456789";
  process.env.MOYASAR_SECRET_KEY = "sk_test_simulated";
  process.env.MOYASAR_WEBHOOK_SECRET = secret;
  return secret;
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
  checkWorkspaceChatQuota,
  resolveBillingStatus,
  resolveWorkspaceEntitlements,
} = await import("../modules/billing/entitlements");
const { runBillingReconciliation } =
  await import("../modules/billing/reconcile");
const { creditsRemaining } = await import("../modules/billing/credits");

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];
const redirect = {
  success: `${ORIGIN}/billing/success`,
  cancel: `${ORIGIN}/billing/cancel`,
};
const [PACK] = billingConfig.topUpPacks;

const sim = createMoyasarSimulator(globalThis.fetch);

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `topup-${label}-${RUN_ID}@example.com`;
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
  const slug = `topup-${label}-${RUN_ID}`;
  const res = await call(owner, "/api/auth/organization/create", {
    name: slug,
    slug,
  });
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  return id;
}

async function buyPack(actor: Actor, referenceId: string) {
  const res = await call(actor, "/api/billing/checkout", {
    variant: { id: PACK!.id },
    referenceId,
    redirect,
  });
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

const webhook = (paymentId: string, type = "payment_paid") =>
  appRouter.request(`${ORIGIN}/api/billing/webhook/moyasar`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      type,
      created_at: new Date().toISOString(),
      secret_token: SECRET,
      account_name: "test",
      live: false,
      data: { id: paymentId, status: "paid", amount: 1, currency: "SAR" },
    }),
  });

const entitlementsOf = async (actor: Actor, referenceId: string) => {
  const res = await appRouter.request(
    `${ORIGIN}/api/billing/entitlements?referenceId=${referenceId}`,
    { headers: { cookie: actor.cookie, origin: ORIGIN } },
  );
  expect(res.status).toBe(200);
  return (await res.json()) as {
    limits: { maxMonthlyMessages: number };
    usage: {
      monthlyMessagesUsed: number;
      activeCredits: number;
      creditsRemaining: number;
    };
  };
};

const creditsOf = (workspaceId: string) =>
  db
    .select()
    .from(messageCredit)
    .where(eq(messageCredit.workspaceId, workspaceId));

let owner: Actor;

beforeAll(async () => {
  vi.stubGlobal("fetch", sim.fetch);
  owner = await signIn("owner");
}, 60_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  const refs = [...orgIds, ...userIds];
  if (refs.length) {
    await db
      .delete(messageCredit)
      .where(inArray(messageCredit.workspaceId, refs));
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

describe("Issue #412: top-up packs", () => {
  it("checkout charges the pack price from the billing config", async () => {
    const referenceId = await createOrg(owner, "price");
    const before = sim.requests.length;
    const attempt = await buyPack(owner, referenceId);
    expect(attempt).toMatchObject({
      variantId: PACK!.id,
      amount: PACK!.cost,
      currency: "SAR",
      interval: null,
    });
    expect(sim.requests.slice(before)[0]!.body).toMatchObject({
      amount: PACK!.cost,
      currency: "SAR",
      metadata: { referenceId, variantId: PACK!.id },
    });
  });

  it("a paid top-up adds its credits once; redelivery adds nothing", async () => {
    const referenceId = await createOrg(owner, "paid");
    const base = await checkWorkspaceChatQuota(referenceId);
    expect(base.credits).toBe(0);

    const attempt = await buyPack(owner, referenceId);
    // Paying alone grants nothing: only the verified webhook does.
    const payment = sim.pay(attempt.providerInvoiceId!);
    expect(await creditsOf(referenceId)).toHaveLength(0);

    expect((await webhook(payment.id)).status).toBe(200);
    const [granted, ...rest] = await creditsOf(referenceId);
    expect(rest).toHaveLength(0);
    expect(granted).toMatchObject({
      credits: PACK!.credits,
      variantId: PACK!.id,
      provider: "moyasar",
      providerPaymentId: payment.id,
      attemptId: attempt.id,
      revokedAt: null,
    });
    // No rollover: the credits end with the UTC month they were bought in.
    const g = granted!.grantedAt;
    expect(granted!.expiresAt).toEqual(
      new Date(Date.UTC(g.getUTCFullYear(), g.getUTCMonth() + 1, 1)),
    );

    // Redeliveries (sequential and concurrent) and a reconciliation pass.
    expect((await webhook(payment.id)).status).toBe(200);
    await Promise.all([webhook(payment.id), webhook(payment.id)]);
    await runBillingReconciliation({
      referenceIds: [referenceId],
      pendingAfterMs: 0,
      now: () => new Date(Date.now() + 60_000),
    });
    expect(await creditsOf(referenceId)).toHaveLength(1);

    const quota = await checkWorkspaceChatQuota(referenceId);
    expect(quota).toMatchObject({
      credits: PACK!.credits,
      limit: base.planLimit + PACK!.credits,
    });
  });

  it("a refunded top-up takes its credits back", async () => {
    const referenceId = await createOrg(owner, "refund");
    const attempt = await buyPack(owner, referenceId);
    const payment = sim.pay(attempt.providerInvoiceId!);
    await webhook(payment.id);
    expect((await checkWorkspaceChatQuota(referenceId)).credits).toBe(
      PACK!.credits,
    );

    sim.refund(payment.id, PACK!.cost);
    await webhook(payment.id, "payment_refunded");
    await webhook(payment.id, "payment_refunded");
    const [row] = await creditsOf(referenceId);
    expect(row!.revokedAt).toBeInstanceOf(Date);
    expect((await checkWorkspaceChatQuota(referenceId)).credits).toBe(0);

    // A refunded pack is not a refunded plan: the billing notice stays "none".
    const { customers, plan } = await resolveWorkspaceEntitlements(referenceId);
    expect(await resolveBillingStatus(customers, plan)).toEqual({
      status: "none",
      periodEndsAt: null,
    });
  });

  it("a top-up never changes the workspace plan", async () => {
    const referenceId = await createOrg(owner, "plan");
    const attempt = await buyPack(owner, referenceId);
    await webhook(sim.pay(attempt.providerInvoiceId!).id);
    expect((await checkWorkspaceChatQuota(referenceId)).plan).toBe("free");
  });
});

describe("Issue #413: usage API", () => {
  it("credits are spent only after the plan allowance", () => {
    expect(creditsRemaining({ used: 0, planLimit: 100, credits: 50 })).toBe(50);
    expect(creditsRemaining({ used: 100, planLimit: 100, credits: 50 })).toBe(
      50,
    );
    expect(creditsRemaining({ used: 120, planLimit: 100, credits: 50 })).toBe(
      30,
    );
    expect(creditsRemaining({ used: 400, planLimit: 100, credits: 50 })).toBe(
      0,
    );
    expect(creditsRemaining({ used: 400, planLimit: 100, credits: 0 })).toBe(0);
  });

  it("entitlements report messages used, limit and credits remaining", async () => {
    const referenceId = await createOrg(owner, "usage");
    const before = await entitlementsOf(owner, referenceId);
    expect(before.usage).toMatchObject({
      monthlyMessagesUsed: 0,
      activeCredits: 0,
      creditsRemaining: 0,
      // Hidden until the owner passes WhatsApp fees through (#413).
      whatsappFees: null,
    });

    const attempt = await buyPack(owner, referenceId);
    await webhook(sim.pay(attempt.providerInvoiceId!).id);
    const after = await entitlementsOf(owner, referenceId);
    expect(after.usage).toMatchObject({
      activeCredits: PACK!.credits,
      creditsRemaining: PACK!.credits,
    });
    expect(after.limits.maxMonthlyMessages).toBe(
      before.limits.maxMonthlyMessages,
    );
  });

  it("an empty referenceId is rejected, never read as a scope", async () => {
    const res = await appRouter.request(
      `${ORIGIN}/api/billing/entitlements?referenceId=`,
      { headers: { cookie: owner.cookie, origin: ORIGIN } },
    );
    expect(res.status).toBe(422);
  });

  it("another user cannot read a workspace's usage", async () => {
    const referenceId = await createOrg(owner, "usage-tenant");
    const stranger = await signIn("stranger");
    const res = await appRouter.request(
      `${ORIGIN}/api/billing/entitlements?referenceId=${referenceId}`,
      { headers: { cookie: stranger.cookie, origin: ORIGIN } },
    );
    expect(res.status).toBe(403);
  });
});
