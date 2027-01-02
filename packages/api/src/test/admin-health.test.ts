import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray, sql } from "@workspace/db";
import {
  agent,
  conversation,
  customer,
  healthDigest,
  message,
  messageSource,
  order,
  organization,
  paymentAttempt,
  session,
  subscription,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { isoWeek } from "../modules/admin/health/calc";
import {
  HEALTH_DIGEST_LOCK_KEY,
  runHealthDigestPass,
} from "../modules/admin/health/digest";
import { getHealthReport } from "../modules/admin/health/queries";
import { getHealthResponseSchema } from "../schema";

import type { HealthDigestEmail } from "../modules/admin/health/digest";

/**
 * Issue #586: the customer health score per workspace and its weekly
 * digest, on recorded rows only (no provider API, no model call). The
 * report runs at a `NOW` in a random past year and only scores workspaces
 * created before it, so other suites' rows never land in it.
 */
const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const YEAR = 1901 + Math.floor(Math.random() * 90);
const NOW = new Date(`${YEAR}-06-15T12:00:00.000Z`);
const WEEK = isoWeek(NOW);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string, role?: "admin"): Promise<Actor> {
  const email = `health-${label}-${RUN_ID}@example.com`;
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

/** A workspace owned by `owner`, created at the start of the test year. */
async function createOrg(owner: Actor, label: string) {
  const res = await call(owner, "/api/auth/organization/create", {
    name: `Health ${label}`,
    slug: `health-${label}-${RUN_ID}`,
  });
  expect(res.status).toBe(200);
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  await db
    .update(organization)
    .set({ createdAt: at("01-01") })
    .where(eq(organization.id, id));
  const [agentRow] = await db
    .insert(agent)
    .values({
      workspaceId: id,
      name: "Agent",
      slug: `agent-${label}-${RUN_ID}`,
    })
    .returning({ id: agent.id });
  return { id, agentId: agentRow!.id };
}

const at = (day: string, time = "12:00:00") =>
  new Date(`${YEAR}-${day}T${time}.000Z`);

/** `count` customer conversations started at `createdAt`; their ids. */
async function seedConversations(
  workspace: { id: string; agentId: string },
  count: number,
  createdAt: Date,
  channel: "widget" | "playground" = "widget",
) {
  if (count === 0) return [];
  const rows = await db
    .insert(conversation)
    .values(
      Array.from({ length: count }, (_, index) => ({
        workspaceId: workspace.id,
        agentId: workspace.agentId,
        visitorId: `v-${index}-${RUN_ID}`,
        channel,
        createdAt,
        lastMessageAt: createdAt,
      })),
    )
    .returning({ id: conversation.id });
  return rows.map((row) => row.id);
}

async function agentReply(
  conversationId: string,
  createdAt: Date,
  { cited = false, refusal = false } = {},
) {
  const [row] = await db
    .insert(message)
    .values({
      conversationId,
      senderType: "agent",
      content: "answer",
      isRefusal: refusal,
      createdAt,
    })
    .returning({ id: message.id });
  if (cited) {
    await db.insert(messageSource).values({
      messageId: row!.id,
      quotedContent: "source",
      similarityScore: 0.9,
      citationIndex: 1,
    });
  }
}

async function ownerSession(
  userId: string,
  createdAt: Date,
  updatedAt: Date,
  impersonatedBy?: string,
) {
  await db.insert(session).values({
    id: `s-${crypto.randomUUID()}`,
    token: `t-${crypto.randomUUID()}`,
    userId,
    createdAt,
    updatedAt,
    expiresAt: new Date(updatedAt.getTime() + 7 * 86_400_000),
    impersonatedBy: impersonatedBy ?? null,
  });
}

let platformAdmin: Actor;
let healthyOwner: Actor;
let healthy: string;
let risky: string;
let handover: string;
let noSession: string;

/** Activated, 10 conversations a week, 1 handed over, owner here 2 days ago. */
async function seedHealthy(owner: Actor) {
  const workspace = await createOrg(owner, "healthy");
  const current = await seedConversations(workspace, 10, at("06-12"));
  await seedConversations(workspace, 10, at("06-05"));
  for (const [index, id] of current.entries()) {
    await agentReply(id, at("06-12"), { cited: index === 0 });
  }
  await db.insert(message).values({
    conversationId: current[1]!,
    senderType: "human",
    senderRef: owner.id,
    content: "a person replied",
    createdAt: at("06-12"),
  });
  await ownerSession(owner.id, at("06-01"), at("06-13"));
  await seedResolvedBilling(workspace.id);
  return workspace.id;
}

/**
 * Billing trouble that is over, or never the customer's: none of it is a
 * failed payment. A Moyasar period left `past_due` but superseded by a
 * later paid one; our own invoice-creation failure (no invoice); a failed
 * Stripe order bought since; a failure 40 days old, touched recently; a
 * refunded Stripe subscription not cancelled yet (`unpaid`, #980).
 */
async function seedResolvedBilling(workspaceId: string) {
  const [moyasarCustomer] = await db
    .insert(customer)
    .values({
      referenceId: workspaceId,
      externalId: `cus-m-${RUN_ID}`,
      provider: "moyasar",
    })
    .returning({ id: customer.id });
  await db.insert(subscription).values([
    {
      customerId: moyasarCustomer!.id,
      externalId: `sub-old-${RUN_ID}`,
      variantId: "premium-monthly",
      status: "past_due",
      store: "moyasar",
      periodStartsAt: at("04-15"),
      periodEndsAt: at("05-15"),
      createdAt: at("04-15"),
    },
    {
      customerId: moyasarCustomer!.id,
      externalId: `sub-new-${RUN_ID}`,
      variantId: "premium-monthly",
      status: "active",
      store: "moyasar",
      periodStartsAt: at("05-20"),
      periodEndsAt: at("06-20"),
      createdAt: at("05-20"),
    },
  ]);
  await db.insert(paymentAttempt).values([
    {
      provider: "moyasar",
      referenceId: workspaceId,
      variantId: "premium-monthly",
      amount: 10_000,
      currency: "sar",
      status: "failed",
      failureReason: "invoice_create_failed",
      createdAt: at("06-11"),
      updatedAt: at("06-11"),
    },
    {
      provider: "moyasar",
      referenceId: workspaceId,
      variantId: "premium-monthly",
      amount: 10_000,
      currency: "sar",
      status: "failed",
      providerInvoiceId: `inv-old-${RUN_ID}`,
      createdAt: at("05-06"),
      updatedAt: at("06-14"),
    },
  ]);
  const [stripeCustomer] = await db
    .insert(customer)
    .values({
      referenceId: workspaceId,
      externalId: `cus-o-${RUN_ID}`,
      provider: "stripe",
    })
    .returning({ id: customer.id });
  const [refunded] = await db
    .insert(subscription)
    .values({
      customerId: stripeCustomer!.id,
      externalId: `sub-r-${RUN_ID}`,
      variantId: "premium-monthly",
      status: "unpaid",
      store: "stripe",
      periodStartsAt: at("06-01"),
      periodEndsAt: at("06-10"),
      createdAt: at("06-01"),
    })
    .returning({ id: subscription.id });
  await db.insert(paymentAttempt).values({
    provider: "stripe",
    referenceId: workspaceId,
    variantId: "premium-monthly",
    amount: 10_000,
    refundedAmount: 10_000,
    currency: "USD",
    status: "refunded",
    subscriptionId: refunded!.id,
    providerInvoiceId: `in-r-${RUN_ID}`,
    paidAt: at("06-01"),
    createdAt: at("06-10"),
  });
  await db.insert(order).values([
    {
      customerId: stripeCustomer!.id,
      externalId: `ord-f-${RUN_ID}`,
      variantId: "premium-monthly",
      status: "failed",
      store: "stripe",
      createdAt: at("06-08"),
      updatedAt: at("06-08"),
    },
    {
      customerId: stripeCustomer!.id,
      externalId: `ord-s-${RUN_ID}`,
      variantId: "premium-monthly",
      status: "succeeded",
      store: "stripe",
      createdAt: at("06-09"),
      updatedAt: at("06-09"),
    },
  ]);
}

/** An owner with no session on record (signed out): unknown, not idle. */
async function seedNoSession(owner: Actor) {
  const workspace = await createOrg(owner, "nosession");
  return workspace.id;
}

/**
 * Never cited (a refusal with a source does not count), no customer
 * conversation this week (a playground one does not count) after 6 the
 * week before, the Free quota used up, owner gone 40 days, a failed
 * payment 5 days ago (an older one was paid since).
 */
async function seedRisky(owner: Actor) {
  const workspace = await createOrg(owner, "risky");
  const previous = await seedConversations(workspace, 6, at("06-03"));
  const [playground] = await seedConversations(
    workspace,
    1,
    at("06-12"),
    "playground",
  );
  await agentReply(playground!, at("06-12"), { cited: true, refusal: true });
  const [erased] = await seedConversations(
    workspace,
    1,
    at("06-04"),
    "playground",
  );
  await db.insert(message).values(
    Array.from({ length: 99 }, (_, i) => ({
      conversationId: i < 40 ? erased! : previous[0]!,
      senderType: "agent" as const,
      content: "answer",
      createdAt: at("06-04"),
    })),
  );
  // Deleted replies stay in the quota used (#1026).
  await db.delete(conversation).where(eq(conversation.id, erased!));
  // Last month's replies are not this month's quota.
  await agentReply(previous[1]!, at("05-31", "23:59:59"));
  await ownerSession(owner.id, at("05-01"), at("05-06"));
  await db.insert(paymentAttempt).values([
    {
      provider: "moyasar",
      referenceId: workspace.id,
      variantId: "premium-monthly",
      amount: 10_000,
      currency: "sar",
      status: "failed",
      providerInvoiceId: `inv-risky-old-${RUN_ID}`,
      createdAt: at("06-02"),
      updatedAt: at("06-02"),
    },
    {
      provider: "moyasar",
      referenceId: workspace.id,
      variantId: "premium-monthly",
      amount: 10_000,
      currency: "sar",
      status: "paid",
      paidAt: at("06-03"),
      createdAt: at("06-03"),
      updatedAt: at("06-03"),
    },
    {
      provider: "moyasar",
      referenceId: workspace.id,
      variantId: "premium-monthly",
      amount: 10_000,
      currency: "sar",
      status: "failed",
      providerInvoiceId: `inv-risky-${RUN_ID}`,
      createdAt: at("06-10"),
      updatedAt: at("06-10"),
    },
  ]);
  return workspace.id;
}

/**
 * 6 conversations this week, 3 a person took part in; the owner was last
 * here 20 days ago (an admin impersonating them yesterday does not count);
 * a past-due Stripe subscription.
 */
async function seedHandover(owner: Actor) {
  const workspace = await createOrg(owner, "handover");
  const current = await seedConversations(workspace, 6, at("06-10"));
  for (const [index, id] of current.entries()) {
    await agentReply(id, at("06-10"), { cited: index === 0 });
    if (index < 3) {
      await db.insert(message).values({
        conversationId: id,
        senderType: "human",
        senderRef: owner.id,
        content: "a person replied",
        createdAt: at("06-10"),
      });
    }
  }
  await ownerSession(owner.id, at("05-20"), at("05-26"));
  await ownerSession(owner.id, at("06-14"), at("06-14"), platformAdmin.id);
  const [stripeCustomer] = await db
    .insert(customer)
    .values({
      referenceId: workspace.id,
      externalId: `cus-h-${RUN_ID}`,
      provider: "stripe",
    })
    .returning({ id: customer.id });
  await db.insert(subscription).values({
    customerId: stripeCustomer!.id,
    externalId: `sub-h-${RUN_ID}`,
    variantId: "premium-monthly",
    status: "past_due",
    store: "stripe",
    periodStartsAt: at("05-01"),
    periodEndsAt: at("06-01"),
    createdAt: at("05-01"),
  });
  return workspace.id;
}

beforeAll(async () => {
  platformAdmin = await signIn("platform", "admin");
  healthyOwner = await signIn("owner-healthy");
  healthy = await seedHealthy(healthyOwner);
  risky = await seedRisky(await signIn("owner-risky"));
  handover = await seedHandover(await signIn("owner-handover"));
  noSession = await seedNoSession(await signIn("owner-nosession"));
});

afterAll(async () => {
  if (orgIds.length) {
    await db
      .delete(paymentAttempt)
      .where(inArray(paymentAttempt.referenceId, orgIds));
    await db.delete(customer).where(inArray(customer.referenceId, orgIds));
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  await db.delete(healthDigest).where(eq(healthDigest.period, WEEK));
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

const byId = async () => {
  const report = await getHealthReport({ now: NOW });
  return {
    report,
    rows: Object.fromEntries(report.rows.map((row) => [row.workspaceId, row])),
  };
};

const lost = (row: { contributions: { signal: string; points: number }[] }) =>
  Object.fromEntries(
    row.contributions.map((entry) => [entry.signal, entry.points]),
  );

describe("admin customer health (issue #586)", () => {
  it("is for platform admins only: signed out 401, a workspace owner 403", async () => {
    expect((await call(null, "/api/admin/health")).status).toBe(401);
    const res = await call(healthyOwner, "/api/admin/health");
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain("Health");
    expect(
      (await call(platformAdmin, "/api/admin/health?level=doomed")).status,
    ).toBe(422);
    expect(
      (await call(platformAdmin, "/api/admin/health?limit=0")).status,
    ).toBe(422);
    const ok = await call(platformAdmin, "/api/admin/health?limit=5");
    expect(ok.status).toBe(200);
    const body = getHealthResponseSchema.parse(await ok.json());
    expect(body.rows.length).toBeLessThanOrEqual(5);
    // Riskiest first.
    const scores = body.rows.map((row) => row.score);
    expect(scores).toEqual([...scores].sort((a, b) => a - b));
  });

  it("scores a healthy workspace 100", async () => {
    const { rows } = await byId();
    expect(rows[healthy]).toMatchObject({
      score: 100,
      level: "healthy",
      metrics: {
        activated: true,
        conversations7d: 10,
        conversationsPrev7d: 10,
        handedOver7d: 1,
        quotaUsed: 10,
        quotaLimit: 100,
        failedPayments: 0,
      },
    });
    expect(rows[healthy]!.metrics.ownerLastSeenAt).toEqual(at("06-13"));
  });

  it("explains a risky workspace's score signal by signal", async () => {
    const { rows } = await byId();
    const row = rows[risky]!;
    expect(row.metrics).toMatchObject({
      activated: false,
      conversations7d: 0,
      conversationsPrev7d: 6,
      quotaUsed: 100,
      quotaLimit: 100,
      failedPayments: 1,
    });
    expect(lost(row)).toEqual({
      activation: 20,
      conversations: 20,
      handover: 0,
      quota: 10,
      ownerLogin: 15,
      payments: 20,
    });
    expect(row.score).toBe(15);
    expect(row.level).toBe("at_risk");
    expect(
      row.contributions.find((entry) => entry.signal === "ownerLogin"),
    ).toMatchObject({ reason: "idleLong", values: { days: 40 } });
  });

  it("counts handovers, ignores impersonation, flags past-due billing", async () => {
    const { rows } = await byId();
    const row = rows[handover]!;
    expect(row.metrics).toMatchObject({
      activated: true,
      conversations7d: 6,
      handedOver7d: 3,
      failedPayments: 1,
    });
    expect(lost(row)).toEqual({
      activation: 0,
      conversations: 0,
      handover: 15,
      quota: 0,
      ownerLogin: 8,
      payments: 20,
    });
    expect(row.score).toBe(57);
    expect(row.level).toBe("watch");
  });

  it("sorts riskiest first, filters by level and limits", async () => {
    const { report } = await byId();
    const ours = report.rows
      .map((row) => row.workspaceId)
      .filter((id) => orgIds.includes(id));
    expect(ours).toEqual([risky, handover, noSession, healthy]);
    expect(report.levels.at_risk).toBeGreaterThanOrEqual(1);

    const atRisk = await getHealthReport({ now: NOW, level: "at_risk" });
    expect(atRisk.rows.every((row) => row.level === "at_risk")).toBe(true);
    expect(atRisk.rows.map((row) => row.workspaceId)).toContain(risky);
    expect(atRisk.total).toBe(report.total);

    const one = await getHealthReport({ now: NOW, limit: 1 });
    expect(one.rows).toHaveLength(1);
  });
});

describe("owner login without a session (issue #586 review)", () => {
  it("is unknown and costs nothing: a signed-out owner is not idle", async () => {
    const { rows } = await byId();
    const row = rows[noSession]!;
    expect(row.metrics.ownerLastSeenAt).toBeNull();
    expect(
      row.contributions.find((entry) => entry.signal === "ownerLogin"),
    ).toMatchObject({ points: 0, reason: "unknown" });
    // Not activated, no conversations: 100 - 20 - 20.
    expect(row.score).toBe(60);
  });
});

describe("weekly health digest (issue #586)", () => {
  const claims = () =>
    db
      .select({ sentAt: healthDigest.sentAt })
      .from(healthDigest)
      .where(eq(healthDigest.period, WEEK));
  const deps = (sent: HealthDigestEmail[]) => ({
    isConfigured: () => true,
    appUrl: `${ORIGIN}/`,
    recipients: async () => ["ops@example.com", "ceo@example.com"],
    send: async (email: HealthDigestEmail) => {
      sent.push(email);
    },
  });

  it("does nothing without email", async () => {
    const sent: HealthDigestEmail[] = [];
    expect(
      await runHealthDigestPass(
        { now: NOW },
        { ...deps(sent), isConfigured: () => false },
      ),
    ).toEqual({ digests: 0, sent: 0 });
    expect(sent).toEqual([]);
    expect(await claims()).toEqual([]);
  });

  it("releases its claim when every send fails, so the next pass retries", async () => {
    await expect(
      runHealthDigestPass(
        { now: NOW },
        {
          ...deps([]),
          send: async () => {
            throw new Error("smtp down");
          },
        },
      ),
    ).rejects.toThrow(/claim released/);
    expect(await claims()).toEqual([]);
  });

  it("only one worker computes the pass at a time", async () => {
    let reports = 0;
    const result = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${HEALTH_DIGEST_LOCK_KEY}))`,
      );
      return runHealthDigestPass(
        { now: NOW },
        {
          ...deps([]),
          report: async () => {
            reports += 1;
            throw new Error("must not run");
          },
        },
      );
    });
    expect(result).toEqual({ digests: 0, sent: 0 });
    expect(reports).toBe(0);
    expect(await claims()).toEqual([]);
  });

  it("emails the riskiest stores with their reasons, once a week", async () => {
    const sent: HealthDigestEmail[] = [];
    expect(await runHealthDigestPass({ now: NOW }, deps(sent))).toEqual({
      digests: 1,
      sent: 2,
    });
    expect(sent.map((email) => email.to)).toEqual([
      "ops@example.com",
      "ceo@example.com",
    ]);
    const { variables } = sent[0]!;
    expect(variables.url).toBe(`${ORIGIN}/admin/health`);
    expect(variables.week).toBe(WEEK);
    expect(variables.workspaces.length).toBeLessThanOrEqual(10);
    const ours = variables.workspaces.filter((entry) =>
      entry.name.startsWith("Health "),
    );
    // Healthy stores are left out; riskiest first.
    expect(ours.map((entry) => entry.name)).toEqual([
      "Health risky",
      "Health handover",
      "Health nosession",
    ]);
    // Each name opens the store's own page in the admin.
    for (const { name, url } of ours) {
      const [store] = await db
        .select({ name: organization.name })
        .from(organization)
        .where(eq(organization.id, url?.split("/").at(-1) ?? ""));
      expect(url).toMatch(`${ORIGIN}/admin/organizations/`);
      expect(store?.name).toBe(name);
    }
    // Only the signals that cost points, most first.
    expect(
      ours[1]!.reasons.map((entry) => [entry.signal, entry.points]),
    ).toEqual([
      ["payments", 20],
      ["handover", 15],
      ["ownerLogin", 8],
    ]);
    expect((await claims()).every((row) => row.sentAt !== null)).toBe(true);

    // Later the same week: already sent. An hour later, not a day: NOW's
    // year is random, so a day later can be Monday of the next ISO week.
    sent.length = 0;
    expect(
      await runHealthDigestPass(
        { now: new Date(NOW.getTime() + 3_600_000) },
        deps(sent),
      ),
    ).toEqual({ digests: 0, sent: 0 });
    expect(sent).toEqual([]);
  });

  it("re-sends a claim a crash left unsent after 15 minutes, not a fresh one", async () => {
    await db
      .update(healthDigest)
      .set({ sentAt: null })
      .where(eq(healthDigest.period, WEEK));
    const sent: HealthDigestEmail[] = [];
    // Fresh: may still be in flight elsewhere.
    expect(await runHealthDigestPass({ now: NOW }, deps(sent))).toEqual({
      digests: 0,
      sent: 0,
    });
    await db
      .update(healthDigest)
      .set({ createdAt: sql`now() - interval '20 minutes'` })
      .where(eq(healthDigest.period, WEEK));
    expect(await runHealthDigestPass({ now: NOW }, deps(sent))).toEqual({
      digests: 1,
      sent: 2,
    });
    const rows = await claims();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.sentAt).not.toBeNull();
  });
});
