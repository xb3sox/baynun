import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { config as billingConfig } from "@workspace/billing";
import { and, eq, inArray, isNull, sql } from "@workspace/db";
import {
  agent,
  aiCostEvent,
  aiMarginAlert,
  channelConnection,
  conversation,
  customer,
  message,
  order,
  organization,
  paymentAttempt,
  subscription,
  user,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  AI_MARGIN_ALERT_LOCK_KEY,
  platformAdminEmails,
  runAiMarginAlertPass,
} from "../modules/admin/margins/alerts";

import type { MarginAlertEmail } from "../modules/admin/margins/alerts";
import type { MarginReport } from "../modules/admin/margins/calc";

/**
 * Issue #588: the admin AI cost vs revenue report and its alerts, on recorded
 * rows only (no provider API, no model call). Each run uses its own month
 * in a past year (a past month is not clipped to now), so other suites'
 * rows never land in it.
 */
const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const YEAR = 1901 + Math.floor(Math.random() * 90);
const MONTH = `${YEAR}-03`;
const userIds: string[] = [];
const orgIds: string[] = [];

/** A monthly config price sold through a non-Moyasar store (halalas). */
const MONTHLY = billingConfig.plans
  .flatMap((plan) => plan.variants)
  .find(
    (v) =>
      v.model === "recurring" &&
      v.interval === "month" &&
      "cost" in v &&
      typeof v.cost === "number" &&
      v.cost > 0,
  ) as { id: string; cost: number };

/** A one-time config price (halalas), or none. */
const ONE_TIME = (billingConfig.plans
  .flatMap((plan) => plan.variants)
  .find(
    (v) =>
      v.model === "one-time" &&
      "cost" in v &&
      typeof v.cost === "number" &&
      v.cost > 0,
  ) as { id: string; cost: number } | undefined) ??
  // #350 sells no one-time plan: an unpriced order adds nothing.
  { id: "no-one-time-variant", cost: 0 };

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string, role?: "admin"): Promise<Actor> {
  const email = `margins-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  userIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true, ...(role ? { role } : {}) })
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

const call = (actor: Actor | null, path: string, body?: unknown) =>
  appRouter.request(`${ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(actor ? { cookie: actor.cookie } : {}),
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function createOrg(owner: Actor, label: string) {
  const res = await call(owner, "/api/auth/organization/create", {
    name: `Margins ${label}`,
    slug: `margins-${label}-${RUN_ID}`,
  });
  expect(res.status).toBe(200);
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  return id;
}

const at = (day: string) => new Date(`${YEAR}-${day}T12:00:00.000Z`);

let owner: Actor;
let platformAdmin: Actor;
let paying: string;
let losing: string;

/** Paying (Moyasar): $4 AI, 3 charged templates, $100 plan + $20 top-up. */
async function seedPaying(workspaceId: string) {
  const [agentRow] = await db
    .insert(agent)
    .values({ workspaceId, name: "Agent", slug: `agent-${RUN_ID}` })
    .returning({ id: agent.id });
  const agentId = agentRow!.id;
  await db.insert(aiCostEvent).values([
    {
      workspaceId,
      agentId,
      model: "gpt-4o-mini",
      promptTokens: 1,
      completionTokens: 1,
      estimatedCostUsd: "1.500000",
      createdAt: at("03-02"),
    },
    {
      workspaceId,
      agentId,
      model: "gpt-4o-mini",
      promptTokens: 1,
      completionTokens: 1,
      estimatedCostUsd: "2.500000",
      status: "errored",
      createdAt: at("03-31"),
    },
    // February: another month.
    {
      workspaceId,
      agentId,
      model: "gpt-4o-mini",
      promptTokens: 1,
      completionTokens: 1,
      estimatedCostUsd: "9.000000",
      createdAt: at("02-27"),
    },
  ]);

  const [connection] = await db
    .insert(channelConnection)
    .values({
      workspaceId,
      agentId,
      phoneNumberId: `pn-${RUN_ID}`,
      sandbox: true,
    })
    .returning({ id: channelConnection.id });
  const [template] = await db
    .insert(whatsappTemplate)
    .values({
      workspaceId,
      connectionId: connection!.id,
      name: "order_update",
      languageCode: "ar",
      category: "utility",
      bodyText: "Order {{1}}",
    })
    .returning({ id: whatsappTemplate.id });
  const [chat] = await db
    .insert(conversation)
    .values({
      workspaceId,
      agentId,
      visitorId: `vis-${RUN_ID}`,
      channel: "whatsapp",
    })
    .returning({ id: conversation.id });
  const sent = (
    templateId: string | null,
    deliveryStatus: "delivered" | "read" | "failed" | "sent",
  ) => ({
    conversationId: chat!.id,
    senderType: "agent" as const,
    content: "Order 1",
    deliveryStatus,
    metadata:
      templateId === null
        ? null
        : {
            whatsappTemplate: {
              templateId,
              name: "order_update",
              languageCode: "ar",
              parameters: ["1"],
            },
          },
    createdAt: at("03-05"),
  });
  await db.insert(message).values([
    sent(template!.id, "delivered"),
    sent(template!.id, "read"),
    // A deleted template: charged at the marketing rate.
    sent("tpl_deleted", "delivered"),
    // Not charged: never delivered, or a free service reply.
    sent(template!.id, "failed"),
    sent(template!.id, "sent"),
    sent(null, "delivered"),
  ]);

  const [moyasarCustomer] = await db
    .insert(customer)
    .values({
      referenceId: workspaceId,
      externalId: `cus-${RUN_ID}`,
      provider: "moyasar",
    })
    .returning({ id: customer.id });
  const [period] = await db
    .insert(subscription)
    .values({
      customerId: moyasarCustomer!.id,
      externalId: `att-${RUN_ID}`,
      variantId: MONTHLY.id,
      status: "active",
      store: "moyasar",
      periodStartsAt: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      periodEndsAt: new Date(`${YEAR}-04-01T00:00:00.000Z`),
    })
    .returning({ id: subscription.id });
  await db.insert(paymentAttempt).values([
    // 375 SAR for March: $100.
    {
      provider: "moyasar",
      referenceId: workspaceId,
      variantId: MONTHLY.id,
      amount: 37_500,
      currency: "SAR",
      interval: "month",
      status: "paid",
      subscriptionId: period!.id,
      paidAt: at("03-01"),
    },
    // A 75 SAR top-up: $20.
    {
      provider: "moyasar",
      referenceId: workspaceId,
      variantId: "topup-1000",
      amount: 7_500,
      currency: "SAR",
      status: "paid",
      paidAt: at("03-10"),
    },
    // Fully refunded: no revenue.
    {
      provider: "moyasar",
      referenceId: workspaceId,
      variantId: "topup-1000",
      amount: 7_500,
      refundedAmount: 7_500,
      currency: "SAR",
      status: "refunded",
      paidAt: at("03-11"),
    },
  ]);
}

/** Paying also bought a one-time plan through Stripe (and refunded one). */
async function seedPayingOrders(workspaceId: string) {
  const [stripeCustomer] = await db
    .insert(customer)
    .values({
      referenceId: workspaceId,
      externalId: `cus-o-${RUN_ID}`,
      provider: "stripe",
    })
    .returning({ id: customer.id });
  await db.insert(order).values([
    {
      customerId: stripeCustomer!.id,
      externalId: `ord-${RUN_ID}`,
      variantId: ONE_TIME.id,
      status: "succeeded",
      store: "stripe",
      createdAt: at("03-12"),
    },
    {
      customerId: stripeCustomer!.id,
      externalId: `ord-r-${RUN_ID}`,
      variantId: ONE_TIME.id,
      status: "refunded",
      store: "stripe",
      createdAt: at("03-13"),
    },
  ]);
}

/** Losing (Stripe): $3 AI, the monthly config price from 16 March. */
async function seedLosing(workspaceId: string) {
  await db.insert(aiCostEvent).values({
    workspaceId,
    model: "gpt-4o",
    promptTokens: 1,
    completionTokens: 1,
    estimatedCostUsd: "30.000000",
    createdAt: at("03-20"),
  });
  const [stripeCustomer] = await db
    .insert(customer)
    .values({
      referenceId: workspaceId,
      externalId: `cus-s-${RUN_ID}`,
      provider: "stripe",
    })
    .returning({ id: customer.id });
  await db.insert(subscription).values({
    customerId: stripeCustomer!.id,
    externalId: `sub-${RUN_ID}`,
    variantId: MONTHLY.id,
    status: "active",
    store: "stripe",
    periodStartsAt: new Date(`${YEAR}-04-16T00:00:00.000Z`),
    periodEndsAt: new Date(`${YEAR}-05-16T00:00:00.000Z`),
    createdAt: new Date(`${YEAR}-03-16T00:00:00.000Z`),
  });
  // Bought in February; March's payment was refunded on the 6th (#980).
  const [refunded] = await db
    .insert(subscription)
    .values({
      customerId: stripeCustomer!.id,
      externalId: `sub-refunded-${RUN_ID}`,
      variantId: MONTHLY.id,
      status: "canceled",
      store: "stripe",
      periodStartsAt: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      periodEndsAt: new Date(`${YEAR}-03-06T00:00:00.000Z`),
      createdAt: new Date(`${YEAR}-02-01T00:00:00.000Z`),
    })
    .returning({ id: subscription.id });
  await db.insert(paymentAttempt).values({
    provider: "stripe",
    referenceId: workspaceId,
    variantId: MONTHLY.id,
    amount: MONTHLY.cost,
    refundedAmount: MONTHLY.cost,
    currency: "SAR",
    interval: "month",
    status: "refunded",
    subscriptionId: refunded!.id,
    paidAt: at("03-01"),
  });
}

beforeAll(async () => {
  owner = await signIn("owner");
  platformAdmin = await signIn("platform", "admin");
  paying = await createOrg(owner, "paying");
  losing = await createOrg(owner, "losing");
  await seedPaying(paying);
  await seedPayingOrders(paying);
  await seedLosing(losing);
});

afterAll(async () => {
  if (orgIds.length) {
    await db
      .delete(paymentAttempt)
      .where(inArray(paymentAttempt.referenceId, orgIds));
    await db.delete(customer).where(inArray(customer.referenceId, orgIds));
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  await db.delete(aiMarginAlert).where(eq(aiMarginAlert.period, MONTH));
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

const report = async () => {
  const res = await call(platformAdmin, `/api/admin/margins?month=${MONTH}`);
  expect(res.status).toBe(200);
  return (await res.json()) as MarginReport;
};

describe("admin AI margin report (issue #588)", () => {
  it("is for platform admins only: signed out 401, a workspace owner 403", async () => {
    expect((await call(null, `/api/admin/margins?month=${MONTH}`)).status).toBe(
      401,
    );
    const res = await call(owner, `/api/admin/margins?month=${MONTH}`);
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain("Margins");
    expect(
      (await call(platformAdmin, "/api/admin/margins?month=2031-13")).status,
    ).toBe(422);
    // No month: the current one.
    expect((await call(platformAdmin, "/api/admin/margins")).status).toBe(200);
  });

  it("totals AI cost, WhatsApp fees and revenue per workspace", async () => {
    const body = await report();
    expect(body.period).toBe(MONTH);
    const byId = Object.fromEntries(body.rows.map((r) => [r.workspaceId, r]));

    // $1.50 + $2.50 (errored turns cost too); February's $9 is not March.
    // 2 utility templates at $0.0115 + 1 deleted one at $0.0455.
    // $100 March period + $20 top-up + the one-time Stripe order at its
    // config price; the refunded top-up and order add nothing.
    const orderUsd = ONE_TIME.cost / 100 / 3.75;
    const revenueUsd = Math.round((120 + orderUsd) * 10_000) / 10_000;
    expect(byId[paying]).toEqual({
      workspaceId: paying,
      name: "Margins paying",
      aiCostUsd: 4,
      whatsappMessages: 3,
      whatsappFeesUsd: 0.0685,
      revenueUsd,
      grossMarginUsd: Math.round((120 + orderUsd - 4.0685) * 10_000) / 10_000,
      marginPercent:
        Math.round(((120 + orderUsd - 4.0685) / (120 + orderUsd)) * 1000) / 10,
      belowThreshold: false,
    });

    // 16 of March's 31 days of the monthly price (halalas, SAR) at 3.75.
    const revenue =
      Math.round(((MONTHLY.cost * 16) / 31 / 100 / 3.75) * 10_000) / 10_000;
    expect(byId[losing]).toMatchObject({
      aiCostUsd: 30,
      whatsappFeesUsd: 0,
      revenueUsd: revenue,
      belowThreshold: true,
    });
    expect(byId[losing]!.marginPercent).toBeLessThan(50);

    // Worst margin first; the run's month holds only these two.
    expect(body.rows.map((r) => r.workspaceId)).toEqual([losing, paying]);
    expect(body.totals.aiCostUsd).toBe(34);
    expect(body.totals.revenueUsd).toBeCloseTo(revenueUsd + revenue, 4);
    expect(body.sarPerUsd).toBe(3.75);
    expect(body.unconvertedCurrencies).toEqual([]);
  });
});

describe("AI margin alerts (issue #588)", () => {
  const now = new Date(`${YEAR}-03-31T10:00:00.000Z`);
  const config = {
    alertMarginPercent: 50,
    monthlySpendCapUsd: 5,
    sarPerUsd: 3.75,
    whatsappFeesUsd: {
      marketing: 0.0455,
      utility: 0.0115,
      authentication: 0.0115,
    },
    minAlertCostUsd: 1,
  };
  const claims = () =>
    db
      .select({
        kind: aiMarginAlert.kind,
        workspaceId: aiMarginAlert.workspaceId,
      })
      .from(aiMarginAlert)
      .where(eq(aiMarginAlert.period, MONTH));

  it("does nothing without email", async () => {
    const sent: MarginAlertEmail[] = [];
    const result = await runAiMarginAlertPass(
      { now },
      {
        isConfigured: () => false,
        send: async (email) => {
          sent.push(email);
        },
      },
    );
    expect(result).toEqual({ alerts: 0, sent: 0 });
    expect(sent).toEqual([]);
    expect(await claims()).toEqual([]);
  });

  it("releases its claims when every send fails, so the next pass retries", async () => {
    await expect(
      runAiMarginAlertPass(
        { now },
        {
          isConfigured: () => true,
          appUrl: ORIGIN,
          config,
          recipients: async () => ["ops@example.com"],
          send: async () => {
            throw new Error("smtp down");
          },
        },
      ),
    ).rejects.toThrow(/claims released/);
    expect(await claims()).toEqual([]);
  });

  it("claims nothing when the recipients cannot be loaded", async () => {
    await expect(
      runAiMarginAlertPass(
        { now },
        {
          isConfigured: () => true,
          appUrl: ORIGIN,
          config,
          recipients: async () => {
            throw new Error("db down");
          },
          send: async () => undefined,
        },
      ),
    ).rejects.toThrow(/db down/);
    expect(await claims()).toEqual([]);
  });

  it("only one worker computes the pass at a time", async () => {
    let reports = 0;
    const result = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${AI_MARGIN_ALERT_LOCK_KEY}))`,
      );
      return runAiMarginAlertPass(
        { now },
        {
          isConfigured: () => true,
          appUrl: ORIGIN,
          config,
          recipients: async () => ["ops@example.com"],
          send: async () => undefined,
          report: async () => {
            reports += 1;
            throw new Error("must not run");
          },
        },
      );
    });
    expect(result).toEqual({ alerts: 0, sent: 0 });
    expect(reports).toBe(0);
    expect(await claims()).toEqual([]);
  });

  it("emails the platform admins once a month per low margin and the cap", async () => {
    const sent: MarginAlertEmail[] = [];
    const deps = {
      isConfigured: () => true,
      appUrl: `${ORIGIN}/`,
      config,
      recipients: async () => ["ops@example.com", "cfo@example.com"],
      send: async (email: MarginAlertEmail) => {
        sent.push(email);
      },
    };
    expect(await runAiMarginAlertPass({ now }, deps)).toEqual({
      alerts: 2,
      sent: 2,
    });
    expect(sent.map((email) => email.to)).toEqual([
      "ops@example.com",
      "cfo@example.com",
    ]);
    const { variables } = sent[0]!;
    expect(variables.url).toBe(`${ORIGIN}/admin/margins?month=${MONTH}`);
    expect(variables.threshold).toBe("50%");
    expect(variables.workspaces.map((w) => w.name)).toEqual(["Margins losing"]);
    expect(variables.totalSpend).toBe("$34.00");
    expect(variables.spendCap).toBe("$5.00");
    expect(
      (await claims()).sort((a, b) => a.kind.localeCompare(b.kind)),
    ).toEqual([
      { kind: "total_spend", workspaceId: null },
      { kind: "workspace_margin", workspaceId: losing },
    ]);

    // The same month again: already alerted, nothing sent.
    sent.length = 0;
    expect(await runAiMarginAlertPass({ now }, deps)).toEqual({
      alerts: 0,
      sent: 0,
    });
    expect(sent).toEqual([]);
  });

  it("marks sent claims, and re-sends one a crash left unsent after 15 minutes", async () => {
    const rows = await db
      .select({ sentAt: aiMarginAlert.sentAt })
      .from(aiMarginAlert)
      .where(eq(aiMarginAlert.period, MONTH));
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.sentAt !== null)).toBe(true);

    // A worker died after claiming: one claim 20 minutes old, one fresh.
    await db
      .update(aiMarginAlert)
      .set({ sentAt: null, createdAt: sql`now() - interval '20 minutes'` })
      .where(
        and(
          eq(aiMarginAlert.period, MONTH),
          eq(aiMarginAlert.workspaceId, losing),
        ),
      );
    await db
      .update(aiMarginAlert)
      .set({ sentAt: null })
      .where(
        and(eq(aiMarginAlert.period, MONTH), isNull(aiMarginAlert.workspaceId)),
      );
    const sent: MarginAlertEmail[] = [];
    const deps = {
      isConfigured: () => true,
      appUrl: ORIGIN,
      config,
      recipients: async () => ["ops@example.com"],
      send: async (email: MarginAlertEmail) => {
        sent.push(email);
      },
    };
    expect(await runAiMarginAlertPass({ now }, deps)).toEqual({
      alerts: 1,
      sent: 1,
    });
    expect(sent[0]!.variables.workspaces.map((w) => w.name)).toEqual([
      "Margins losing",
    ]);
    // The fresh claim may still be in flight elsewhere: not re-sent.
    expect(sent[0]!.variables.totalSpend).toBe("");
    const [resent] = await db
      .select({ sentAt: aiMarginAlert.sentAt })
      .from(aiMarginAlert)
      .where(
        and(
          eq(aiMarginAlert.period, MONTH),
          eq(aiMarginAlert.workspaceId, losing),
        ),
      );
    expect(resent!.sentAt).not.toBeNull();
  });

  it("indexes AI costs by time for the platform-wide month total", async () => {
    const indexes = await db.execute<{ indexdef: string }>(
      sql`select indexdef from pg_indexes where tablename = 'ai_cost_event'`,
    );
    expect(
      indexes.some((row) =>
        /\(created_at, workspace_id, estimated_cost_usd\)/.test(row.indexdef),
      ),
    ).toBe(true);
  });

  it("finds verified, not banned platform admins", async () => {
    const emails = await platformAdminEmails();
    expect(emails).toContain(`margins-platform-${RUN_ID}@example.com`);
    expect(emails).not.toContain(`margins-owner-${RUN_ID}@example.com`);
    await db
      .update(user)
      .set({ banned: true })
      .where(eq(user.id, platformAdmin.id));
    expect(await platformAdminEmails()).not.toContain(
      `margins-platform-${RUN_ID}@example.com`,
    );
  });
});
