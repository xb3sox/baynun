/**
 * Issue #585: the cancel flow asks one reason, offers a downgrade (Moyasar
 * has no pause) to a store leaving over price, stops the renewal, and sends
 * one win-back email 14 days later (AR/EN, with List-Unsubscribe). Reasons
 * show in admin and the KPI funnel.
 *
 * Moyasar is the simulator (no network); email sends are captured.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, desc, eq, inArray } from "@workspace/db";
import {
  auditEvent,
  billingEmailOptOut,
  customer,
  organization,
  paymentAttempt,
  paymentEvent,
  subscription,
  subscriptionCancellation,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { createMoyasarSimulator } from "./moyasar-simulator";

import type { WinBackEmail } from "../modules/billing/win-back";
import type { RenewalPriceChange } from "@workspace/billing-web/moyasar";

const SECRET = vi.hoisted(() => {
  const secret = "whsec_test_moyasar_0123456789";
  process.env.MOYASAR_SECRET_KEY = "sk_test_simulated";
  process.env.MOYASAR_WEBHOOK_SECRET = secret;
  process.env.URL ??= "http://localhost:3000";
  return secret;
});

// Two SAR plans, so a store on the dearer one can be offered the cheaper.
vi.mock("@workspace/billing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@workspace/billing")>();
  const base = {
    type: "flat",
    custom: false,
    hidden: false,
    currency: "sar",
    model: "recurring",
    interval: "month",
  } as const;
  const variants: Record<string, unknown> = {
    "sar-ent": { ...base, id: "sar-ent", cost: 29_900 },
    "sar-pro": { ...base, id: "sar-pro", cost: 9_900 },
  };
  return {
    ...actual,
    // Founding-50 seats are global; founding-checkout.test.ts owns them.
    FOUNDING_OFFER: { ...actual.FOUNDING_OFFER, stores: 0 },
    // Plan checkout ships off (`PAID_CHECKOUT_ENABLED`); this suite buys plans.
    PAID_CHECKOUT_ENABLED: true,
    findVariantById: (id: string) =>
      (variants[id] as ReturnType<typeof actual.findVariantById>) ??
      actual.findVariantById(id),
    findDowngradeVariant: (id: string) =>
      id === "sar-ent"
        ? {
            plan: { id: "starter" },
            variant: variants["sar-pro"],
            cost: 9_900,
          }
        : null,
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
const { renewMoyasarSubscriptions } =
  await import("@workspace/billing-web/moyasar");
const { runWinBackPass, billingEmailOneClickUrl, WIN_BACK_DELAY_MS } =
  await import("../modules/billing/win-back");
const { getFunnel } = await import("../modules/admin/funnel/queries");
const { listCancellations } =
  await import("../modules/admin/cancellations/queries");

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const DAY = 24 * 60 * 60 * 1000;
const RETURN_URL = `${ORIGIN}/dashboard/settings/billing`;
const userIds: string[] = [];
const orgIds: string[] = [];

const sim = createMoyasarSimulator(globalThis.fetch);

interface Actor {
  id: string;
  email: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `cancel-${label}-${RUN_ID}@example.com`;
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

const call = (actor: Actor, path: string, body?: unknown, method = "POST") =>
  appRouter.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      cookie: actor.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });

async function createOrg(actor: Actor, label: string) {
  const slug = `cxl-${label}-${RUN_ID}`;
  const res = await call(actor, "/api/auth/organization/create", {
    name: slug,
    slug,
  });
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  return id;
}

const webhook = (paymentId: string) =>
  appRouter.request(`${ORIGIN}/api/billing/webhook/moyasar`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      type: "payment_paid",
      created_at: new Date().toISOString(),
      secret_token: SECRET,
      account_name: "test",
      live: false,
      data: { id: paymentId, status: "paid", amount: 1, currency: "SAR" },
    }),
  });

/** A paid monthly period on `variant`; returns its subscription row. */
async function paidPeriod(referenceId: string, variant: string) {
  const res = await call(owner, "/api/billing/checkout", {
    variant: { id: variant },
    referenceId,
    // With 15% VAT.
    shownTotal: variant === "sar-ent" ? 34_385 : 11_385,
    redirect: { success: RETURN_URL, cancel: RETURN_URL },
  });
  expect(res.status).toBe(200);
  const [attempt] = await db
    .select()
    .from(paymentAttempt)
    .where(eq(paymentAttempt.referenceId, referenceId))
    .orderBy(desc(paymentAttempt.createdAt))
    .limit(1);
  const payment = sim.pay(attempt!.providerInvoiceId!);
  expect((await webhook(payment.id)).status).toBe(200);
  const [sub] = await subscriptionsOf(referenceId);
  expect(sub).toMatchObject({ status: "active", variantId: variant });
  return sub!;
}

const subscriptionsOf = async (referenceId: string) =>
  db
    .select({ sub: subscription })
    .from(subscription)
    .innerJoin(customer, eq(customer.id, subscription.customerId))
    .where(eq(customer.referenceId, referenceId))
    .orderBy(desc(subscription.periodEndsAt))
    .then((rows) => rows.map((row) => row.sub));

const options = (actor: Actor, referenceId: string, subscriptionId: string) =>
  call(
    actor,
    `/api/billing/cancel?${new URLSearchParams({ referenceId, subscriptionId })}`,
    undefined,
    "GET",
  );

const cancel = (
  actor: Actor,
  referenceId: string,
  subscriptionId: string,
  body: Record<string, unknown>,
) =>
  call(actor, "/api/billing/cancel", {
    referenceId,
    subscriptionId,
    locale: "en",
    redirectUrl: RETURN_URL,
    ...body,
  });

const cancellationOf = async (subscriptionId: string) =>
  (
    await db
      .select()
      .from(subscriptionCancellation)
      .where(eq(subscriptionCancellation.subscriptionId, subscriptionId))
  )[0];

type PriceChangeHook = (notice: RenewalPriceChange) => Promise<void>;

const renew = (
  referenceId: string,
  at: Date,
  onPriceChange = vi.fn<PriceChangeHook>(),
) =>
  renewMoyasarSubscriptions({
    returnUrl: RETURN_URL,
    referenceIds: [referenceId],
    now: () => at,
    onPriceChange,
    onDowngradeWarning: () => Promise.reject(new Error("no warning expected")),
    onDowngrade: () => Promise.reject(new Error("no downgrade expected")),
  });

/** Moves the cancel `days` into the past (the period keeps its end). */
const backdateCancel = (subscriptionId: string, days: number) =>
  db
    .update(subscriptionCancellation)
    .set({ createdAt: new Date(Date.now() - days * DAY) })
    .where(eq(subscriptionCancellation.subscriptionId, subscriptionId));

/** The canceled period ended (access is over) `days` ago. */
const endPeriod = (subscriptionId: string, days = 1) =>
  db
    .update(subscription)
    .set({ periodEndsAt: new Date(Date.now() - days * DAY) })
    .where(eq(subscription.id, subscriptionId));

/** Moves the cancel `days` into the past and ends its period, so the win-back is due. */
const backdate = async (subscriptionId: string, days: number) => {
  await backdateCancel(subscriptionId, days);
  await endPeriod(subscriptionId);
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Holds the period's row lock (as a concurrent cancel or renewal would),
 * starts `racer`, lets it reach the lock, then runs `meanwhile` and commits.
 */
const raceOnLock = async <T>(
  subscriptionId: string,
  racer: () => Promise<T> | T,
  meanwhile: (tx: Tx) => Promise<unknown>,
) => {
  let pending: Promise<T> | T | undefined;
  await db.transaction(async (tx) => {
    await tx
      .select({ id: subscription.id })
      .from(subscription)
      .where(eq(subscription.id, subscriptionId))
      .for("update");
    pending = Promise.resolve(racer());
    await sleep(500);
    await meanwhile(tx);
  });
  return await pending!;
};

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A renewal row the pass wrote but has not bound an invoice to yet. */
const inFlightRenewal = (
  referenceId: string,
  subscriptionId: string,
  writer: Pick<typeof db, "insert"> = db,
) =>
  writer
    .insert(paymentAttempt)
    .values({
      provider: "moyasar",
      referenceId,
      variantId: "sar-ent",
      amount: 29_900,
      currency: "SAR",
      interval: "month",
      renewsSubscriptionId: subscriptionId,
    })
    .returning()
    .then((rows) => rows[0]!);

const winBack = (referenceIds: string[]) => {
  const sent: WinBackEmail[] = [];
  const pass = runWinBackPass({
    referenceIds,
    isConfigured: () => true,
    send: (email) => {
      sent.push(email);
      return Promise.resolve();
    },
  });
  return pass.then((result) => ({ result, sent }));
};

let owner: Actor;
let member: Actor;
let outsider: Actor;

beforeAll(async () => {
  vi.stubGlobal("fetch", sim.fetch);
  owner = await signIn("owner");
  member = await signIn("member");
  outsider = await signIn("outsider");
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

describe("cancel flow (#585)", () => {
  it("offers a downgrade (no pause on Moyasar) only from a dearer plan", async () => {
    const ent = await createOrg(owner, "offer-ent");
    const pro = await createOrg(owner, "offer-pro");
    const entSub = await paidPeriod(ent, "sar-ent");
    const proSub = await paidPeriod(pro, "sar-pro");

    const entRes = await options(owner, ent, entSub.id);
    expect(entRes.status).toBe(200);
    expect(await entRes.json()).toMatchObject({
      cancellation: null,
      periodEndsAt: entSub.periodEndsAt.toISOString(),
      offers: {
        pause: false,
        downgrade: {
          variantId: "sar-pro",
          planId: "starter",
          amount: 11_385, // 99 SAR + 15% VAT
          currency: "SAR",
          interval: "month",
        },
      },
    });

    const proRes = await options(owner, pro, proSub.id);
    expect(await proRes.json()).toMatchObject({
      offers: { pause: false, downgrade: null },
    });
  });

  it("asks exactly one of five reasons; `other` needs its text (422 otherwise)", async () => {
    const ref = await createOrg(owner, "reasons");
    const sub = await paidPeriod(ref, "sar-pro");

    expect((await cancel(owner, ref, sub.id, {})).status).toBe(422);
    expect(
      (await cancel(owner, ref, sub.id, { reason: "too_many_emails" })).status,
    ).toBe(422);
    expect((await cancel(owner, ref, sub.id, { reason: "other" })).status).toBe(
      422,
    );
    expect(
      (await cancel(owner, ref, sub.id, { reason: "other", details: "   " }))
        .status,
    ).toBe(422);
    expect(
      (
        await cancel(owner, ref, sub.id, {
          reason: "other",
          details: "x".repeat(501),
        })
      ).status,
    ).toBe(422);
    expect(await cancellationOf(sub.id)).toBeUndefined();

    const ok = await cancel(owner, ref, sub.id, {
      reason: "other",
      details: "  We are closing the store  ",
    });
    expect(ok.status).toBe(200);
    expect(await cancellationOf(sub.id)).toMatchObject({
      reason: "other",
      details: "We are closing the store",
      outcome: "canceled",
    });
  });

  it("drops free text for a listed reason", async () => {
    const ref = await createOrg(owner, "no-details");
    const sub = await paidPeriod(ref, "sar-pro");
    const res = await cancel(owner, ref, sub.id, {
      reason: "missing_feature",
      details: "Instagram DMs",
    });
    expect(res.status).toBe(200);
    expect(await cancellationOf(sub.id)).toMatchObject({
      reason: "missing_feature",
      details: null,
    });
  });

  it("members cannot cancel; another workspace's period is not found", async () => {
    const ref = await createOrg(owner, "perm");
    const sub = await paidPeriod(ref, "sar-pro");
    await auth.api.addMember({
      body: { userId: member.id, organizationId: ref, role: "member" },
    });
    const other = await createOrg(outsider, "perm-other");

    expect(
      (await cancel(member, ref, sub.id, { reason: "price" })).status,
    ).toBe(403);
    expect((await options(member, ref, sub.id)).status).toBe(403);
    // The outsider names their own workspace and someone else's period.
    expect(
      (await cancel(outsider, other, sub.id, { reason: "price" })).status,
    ).toBe(404);
    expect((await options(outsider, other, sub.id)).status).toBe(404);
    expect(await cancellationOf(sub.id)).toBeUndefined();
  });

  it("cancel stops the renewal: no invoice, no overdue or downgrade notice", async () => {
    const ref = await createOrg(owner, "stop");
    const sub = await paidPeriod(ref, "sar-pro");

    const res = await cancel(owner, ref, sub.id, {
      reason: "not_enough_value",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      outcome: "canceled",
      url: null,
      periodEndsAt: sub.periodEndsAt.toISOString(),
    });
    expect(
      await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, ref),
            eq(auditEvent.action, "billing.subscription.canceled"),
          ),
        ),
    ).toHaveLength(1);

    // Access stays until the period ends; nothing is invoiced or downgraded.
    const before = await renew(ref, new Date(sub.periodEndsAt.getTime() - DAY));
    expect(before).toMatchObject({ invoiced: 0, errors: 0 });
    const after = await renew(
      ref,
      new Date(sub.periodEndsAt.getTime() + 8 * DAY),
    );
    expect(after).toMatchObject({
      invoiced: 0,
      pastDue: 0,
      warned: 0,
      downgraded: 0,
    });

    expect((await cancel(owner, ref, sub.id, { reason: "price" })).status).toBe(
      409,
    );
    expect(await (await options(owner, ref, sub.id)).json()).toMatchObject({
      cancellation: { outcome: "canceled", reason: "not_enough_value" },
    });
  });

  it("cancel closes an issued renewal invoice at Moyasar", async () => {
    const ref = await createOrg(owner, "close");
    const sub = await paidPeriod(ref, "sar-pro");
    const at = new Date(sub.periodEndsAt.getTime() - DAY);
    expect(await renew(ref, at)).toMatchObject({ invoiced: 1 });
    const [renewal] = await db
      .select()
      .from(paymentAttempt)
      .where(eq(paymentAttempt.renewsSubscriptionId, sub.id));

    const sent = sim.requests.length;
    const res = await cancel(owner, ref, sub.id, { reason: "switching_tool" });
    expect(res.status).toBe(200);
    expect(
      sim.requests
        .slice(sent)
        .some(
          (req) =>
            req.method === "PUT" &&
            req.path === `/invoices/${renewal!.providerInvoiceId}/cancel`,
        ),
    ).toBe(true);
    const [closed] = await db
      .select()
      .from(paymentAttempt)
      .where(eq(paymentAttempt.id, renewal!.id));
    expect(closed).toMatchObject({
      status: "expired",
      failureReason: "canceled",
    });

    expect(
      await renew(ref, new Date(sub.periodEndsAt.getTime() + 8 * DAY)),
    ).toMatchObject({ pastDue: 0, warned: 0, downgraded: 0 });
  });

  it("a store leaving over price can take the downgrade: the next renewal is the cheaper plan", async () => {
    const ref = await createOrg(owner, "down");
    const sub = await paidPeriod(ref, "sar-ent");

    const res = await cancel(owner, ref, sub.id, {
      reason: "price",
      accept: "downgrade",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "downgraded" });
    expect(await cancellationOf(sub.id)).toMatchObject({
      outcome: "downgraded",
      downgradeVariantId: "sar-pro",
    });

    const onPriceChange = vi.fn<PriceChangeHook>();
    const sent = sim.requests.length;
    expect(
      await renew(
        ref,
        new Date(sub.periodEndsAt.getTime() - DAY),
        onPriceChange,
      ),
    ).toMatchObject({ invoiced: 1 });
    const invoice = sim.requests
      .slice(sent)
      .find((req) => req.method === "POST" && req.path === "/invoices");
    expect(invoice?.body).toMatchObject({
      amount: 11_385, // 99 SAR + 15% VAT
      metadata: { variantId: "sar-pro" },
    });
    // A downgrade the store chose is not a catalog price change.
    expect(onPriceChange).not.toHaveBeenCalled();
  });

  it("refuses the downgrade for another reason, without an offer, or once the renewal is issued", async () => {
    const ref = await createOrg(owner, "down-no");
    const sub = await paidPeriod(ref, "sar-ent");
    expect(
      (
        await cancel(owner, ref, sub.id, {
          reason: "missing_feature",
          accept: "downgrade",
        })
      ).status,
    ).toBe(400);

    const pro = await createOrg(owner, "down-pro");
    const proSub = await paidPeriod(pro, "sar-pro");
    expect(
      (
        await cancel(owner, pro, proSub.id, {
          reason: "price",
          accept: "downgrade",
        })
      ).status,
    ).toBe(409);

    await renew(ref, new Date(sub.periodEndsAt.getTime() - DAY));
    expect(await (await options(owner, ref, sub.id)).json()).toMatchObject({
      offers: { downgrade: null },
    });
    expect(
      (
        await cancel(owner, ref, sub.id, {
          reason: "price",
          accept: "downgrade",
        })
      ).status,
    ).toBe(409);
    expect(await cancellationOf(sub.id)).toBeUndefined();
  });

  it("a downgraded store can still cancel", async () => {
    const ref = await createOrg(owner, "down-cancel");
    const sub = await paidPeriod(ref, "sar-ent");
    await cancel(owner, ref, sub.id, { reason: "price", accept: "downgrade" });
    const res = await cancel(owner, ref, sub.id, { reason: "price" });
    expect(res.status).toBe(200);
    expect(await cancellationOf(sub.id)).toMatchObject({
      outcome: "canceled",
      downgradeVariantId: null,
    });
    expect(
      await renew(ref, new Date(sub.periodEndsAt.getTime() - DAY)),
    ).toMatchObject({ invoiced: 0 });
  });
});

describe("win-back email (#585)", () => {
  it("is sent once, 14 days after the cancel, in AR or EN, with List-Unsubscribe", async () => {
    const ar = await createOrg(owner, "wb-ar");
    const en = await createOrg(owner, "wb-en");
    const arSub = await paidPeriod(ar, "sar-pro");
    const enSub = await paidPeriod(en, "sar-pro");
    await cancel(owner, ar, arSub.id, { reason: "price", locale: "ar" });
    await cancel(owner, en, enSub.id, { reason: "price", locale: "en" });

    expect(WIN_BACK_DELAY_MS).toBe(14 * DAY);
    await backdate(arSub.id, 13);
    await backdate(enSub.id, 13);
    expect((await winBack([ar, en])).sent).toHaveLength(0);

    await backdate(arSub.id, 14);
    await backdate(enSub.id, 14);
    const first = await winBack([ar, en]);
    expect(first.result).toMatchObject({ sent: 2 });
    expect(
      first.sent
        .map((email) => email.locale)
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(["ar", "en"]);
    expect(first.sent.every((email) => email.to === owner.email)).toBe(true);
    for (const email of first.sent) {
      expect(email.template).toBe("win-back");
      expect(email.headers["List-Unsubscribe"]).toContain(
        "/api/billing/email/unsubscribe?",
      );
      expect(email.variables.unsubscribeUrl).toContain(
        `/${email.locale}/email/unsubscribe?`,
      );
    }
    expect(await cancellationOf(arSub.id)).toMatchObject({
      winBackResult: "sent",
    });

    // Once: a later pass sends nothing.
    expect((await winBack([ar, en])).sent).toHaveLength(0);
  });

  it("honours a one-click unsubscribe; a bad token changes nothing", async () => {
    const ref = await createOrg(outsider, "wb-unsub");
    const sub = await paidPeriodBy(outsider, ref, "sar-pro");
    await cancel(outsider, ref, sub.id, { reason: "price" });
    await backdate(sub.id, 15);

    const url = new URL(billingEmailOneClickUrl(ORIGIN, outsider.id, "en"));
    const bad = new URL(url);
    bad.searchParams.set("t", "0".repeat(64));
    // Mail clients post it without cookies or an Origin header.
    const post = (target: URL) =>
      appRouter.request(target.toString(), {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      });
    expect((await post(bad)).status).toBe(200);
    expect(
      await db
        .select()
        .from(billingEmailOptOut)
        .where(eq(billingEmailOptOut.userId, outsider.id)),
    ).toHaveLength(0);
    expect((await post(url)).status).toBe(200);
    expect((await post(url)).status).toBe(200);
    expect(
      await db
        .select()
        .from(billingEmailOptOut)
        .where(eq(billingEmailOptOut.userId, outsider.id)),
    ).toHaveLength(1);

    const { result, sent } = await winBack([ref]);
    expect(sent).toHaveLength(0);
    expect(result).toMatchObject({ skipped: 1 });
    expect(await cancellationOf(sub.id)).toMatchObject({
      winBackResult: "unsubscribed",
    });

    // A client without one-click support opens the page instead.
    const get = await appRouter.request(url.toString());
    expect(get.status).toBe(303);
    expect(get.headers.get("location")).toMatch(/^\/en\/email\/unsubscribe\?/);
  });

  it("skips a store that subscribed again", async () => {
    const ref = await createOrg(owner, "wb-back");
    const sub = await paidPeriod(ref, "sar-pro");
    await cancel(owner, ref, sub.id, { reason: "price" });
    await backdate(sub.id, 15);
    // Paid again: a later period supersedes the canceled one.
    await paidPeriod(ref, "sar-ent");

    const { sent } = await winBack([ref]);
    expect(sent).toHaveLength(0);
    expect(await cancellationOf(sub.id)).toMatchObject({
      winBackResult: "resubscribed",
    });
  });

  it("does not claim anything while email is not configured", async () => {
    const ref = await createOrg(owner, "wb-off");
    const sub = await paidPeriod(ref, "sar-pro");
    await cancel(owner, ref, sub.id, { reason: "price" });
    await backdate(sub.id, 15);
    const send = vi.fn<(email: WinBackEmail) => Promise<void>>();
    expect(
      await runWinBackPass({
        referenceIds: [ref],
        isConfigured: () => false,
        send,
      }),
    ).toMatchObject({ sent: 0 });
    expect(send).not.toHaveBeenCalled();
    expect((await cancellationOf(sub.id))?.winBackAt).toBeNull();
  });
});

describe("review fixes (#585)", () => {
  it("refuses to cancel while a renewal invoice is being issued (409 renewalInProgress)", async () => {
    const ref = await createOrg(owner, "inflight");
    const sub = await paidPeriod(ref, "sar-pro");
    await inFlightRenewal(ref, sub.id);

    const res = await cancel(owner, ref, sub.id, { reason: "price" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "billing:error.renewalInProgress",
    });
    expect(await cancellationOf(sub.id)).toBeUndefined();
  });

  it("a cancel still holds when the renewal attempt is busy (webhook holds its lock)", async () => {
    const ref = await createOrg(owner, "busy");
    const sub = await paidPeriod(ref, "sar-pro");
    expect(
      await renew(ref, new Date(sub.periodEndsAt.getTime() - DAY)),
    ).toMatchObject({ invoiced: 1 });
    const [renewal] = await db
      .select()
      .from(paymentAttempt)
      .where(eq(paymentAttempt.renewsSubscriptionId, sub.id));

    // A webhook or the reconciliation job holds the attempt's row lock.
    const res = await db.transaction(async (tx) => {
      await tx
        .select({ id: paymentAttempt.id })
        .from(paymentAttempt)
        .where(eq(paymentAttempt.id, renewal!.id))
        .for("update");
      return cancel(owner, ref, sub.id, { reason: "price" });
    });
    expect(res.status).toBe(200);
    expect(sim.invoices.get(renewal!.providerInvoiceId!)?.status).toBe(
      "canceled",
    );
    expect(await cancellationOf(sub.id)).toMatchObject({
      outcome: "canceled",
    });
    expect(
      await renew(ref, new Date(sub.periodEndsAt.getTime() + 8 * DAY)),
    ).toMatchObject({ invoiced: 0, pastDue: 0, warned: 0, downgraded: 0 });
  });

  it("refuses to cancel a period whose renewal is already paid (409 renewalPaid)", async () => {
    const ref = await createOrg(owner, "paid-early");
    const sub = await paidPeriod(ref, "sar-pro");
    await renew(ref, new Date(sub.periodEndsAt.getTime() - DAY));
    const [renewal] = await db
      .select()
      .from(paymentAttempt)
      .where(eq(paymentAttempt.renewsSubscriptionId, sub.id));
    const payment = sim.pay(renewal!.providerInvoiceId!);
    expect((await webhook(payment.id)).status).toBe(200);
    expect(await subscriptionsOf(ref)).toHaveLength(2);

    const res = await cancel(owner, ref, sub.id, { reason: "price" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "billing:error.renewalPaid",
    });
    expect(await cancellationOf(sub.id)).toBeUndefined();
  });

  it("refuses to cancel a period a later paid period follows (409 renewalPaid)", async () => {
    const ref = await createOrg(owner, "future");
    const sub = await paidPeriod(ref, "sar-pro");
    const [later] = await db
      .insert(subscription)
      .values({
        customerId: sub.customerId,
        externalId: `later-${sub.id}`,
        variantId: sub.variantId,
        status: "active",
        store: "moyasar",
        periodStartsAt: sub.periodEndsAt,
        periodEndsAt: new Date(sub.periodEndsAt.getTime() + 30 * DAY),
      })
      .returning();
    const res = await cancel(owner, ref, sub.id, { reason: "price" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "billing:error.renewalPaid",
    });
    await db.delete(subscription).where(eq(subscription.id, later!.id));
  });

  it("a downgrade waits for a renewal that holds the period, then is refused", async () => {
    const ref = await createOrg(owner, "race-api");
    const sub = await paidPeriod(ref, "sar-ent");
    const res = await raceOnLock(
      sub.id,
      () =>
        cancel(owner, ref, sub.id, { reason: "price", accept: "downgrade" }),
      (tx) => inFlightRenewal(ref, sub.id, tx),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "billing:error.downgradeUnavailable",
    });
    expect(await cancellationOf(sub.id)).toBeUndefined();
  });

  it("a renewal waits for a downgrade that holds the period, then bills the cheaper plan", async () => {
    const ref = await createOrg(owner, "race-renew");
    const sub = await paidPeriod(ref, "sar-ent");
    const sent = sim.requests.length;
    await raceOnLock(
      sub.id,
      () => renew(ref, new Date(sub.periodEndsAt.getTime() - DAY)),
      (tx) =>
        tx.insert(subscriptionCancellation).values({
          workspaceId: ref,
          subscriptionId: sub.id,
          variantId: sub.variantId,
          reason: "price",
          outcome: "downgraded",
          downgradeVariantId: "sar-pro",
          locale: "en",
          periodEndsAt: sub.periodEndsAt,
        }),
    );
    const invoice = sim.requests
      .slice(sent)
      .find((req) => req.method === "POST" && req.path === "/invoices");
    expect(invoice?.body).toMatchObject({
      amount: 11_385, // 99 SAR + 15% VAT
      metadata: { variantId: "sar-pro" },
    });
  });

  it("waits for the canceled period to end before the win-back", async () => {
    const ref = await createOrg(owner, "wb-running");
    const sub = await paidPeriod(ref, "sar-pro");
    await cancel(owner, ref, sub.id, { reason: "price" });
    // 15 days after the cancel, but the paid period still runs.
    await backdateCancel(sub.id, 15);
    expect((await winBack([ref])).sent).toHaveLength(0);
    expect((await cancellationOf(sub.id))?.winBackAt).toBeNull();

    await endPeriod(sub.id);
    expect((await winBack([ref])).sent).toHaveLength(1);
  });
});

describe("admin and KPI dashboard (#585)", () => {
  it("lists the reasons in admin and counts them in the funnel", async () => {
    const ref = await createOrg(owner, "kpi");
    const sub = await paidPeriod(ref, "sar-pro");
    await cancel(owner, ref, sub.id, {
      reason: "other",
      details: "Seasonal store",
    });

    const funnel = await getFunnel({ days: 1 });
    expect(funnel.cancellations.total).toBeGreaterThanOrEqual(1);
    expect(funnel.cancellations.byReason.other).toBeGreaterThanOrEqual(1);
    expect(Object.keys(funnel.cancellations.byReason).sort()).toEqual([
      "missing_feature",
      "not_enough_value",
      "other",
      "price",
      "switching_tool",
    ]);

    const { rows } = await listCancellations();
    expect(rows.find((row) => row.subscriptionId === sub.id)).toMatchObject({
      workspaceId: ref,
      workspaceName: `cxl-kpi-${RUN_ID}`,
      reason: "other",
      details: "Seasonal store",
      outcome: "canceled",
      variantId: "sar-pro",
    });
  });
});

/** `paidPeriod` paid by another owner (their own workspace). */
async function paidPeriodBy(
  actor: Actor,
  referenceId: string,
  variant: string,
) {
  const saved = owner;
  owner = actor;
  try {
    return await paidPeriod(referenceId, variant);
  } finally {
    owner = saved;
  }
}
