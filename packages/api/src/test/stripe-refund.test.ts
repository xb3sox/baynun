/**
 * Issue #980: a refund made in Stripe shows in billing status. Signed
 * webhooks run through the app router into the real database, against a
 * stubbed Stripe SDK holding test-mode shaped objects (no network). Refund
 * events carry only ids we trust; amounts, statuses and periods are read
 * from the stub, as from Stripe's API.
 */
import { createHmac } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

import { canSubscriptionStillBill } from "@workspace/billing";
import { and, eq, inArray } from "@workspace/db";
import {
  auditEvent,
  customer,
  organization,
  paymentAttempt,
  paymentEvent,
  taxCreditNote,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

interface StubInvoice {
  id: string;
  created: number;
  customer: string;
  currency: string;
  status: string;
  total: number;
  amount_paid: number;
  status_transitions: { paid_at: number | null };
  parent: {
    subscription_details: {
      subscription: string;
      metadata?: Record<string, string>;
    };
  } | null;
  total_discount_amounts?: { amount: number }[];
  lines: {
    has_more: boolean;
    data: { period: { start: number; end: number } }[];
  };
}

interface StubSubscription {
  id: string;
  customer: string;
  status: string;
  latest_invoice: string;
  cancel_at: number | null;
  cancel_at_period_end: boolean;
  trial_start: null;
  trial_end: null;
  items: { data: Record<string, unknown>[] };
}

interface StubRefund {
  id: string;
  object: "refund";
  payment_intent: string;
  amount: number;
  status: string;
  created: number;
}

const { stub, list } = vi.hoisted(() => ({
  stub: {
    subscriptions: new Map<string, StubSubscription>(),
    invoices: new Map<string, StubInvoice>(),
    /** Invoice payments, by payment intent. */
    payments: new Map<string, { invoice: string; status: string }>(),
    /** Runs once, after the next invoice list was read. */
    afterInvoiceList: null as (() => Promise<void>) | null,
    /** Runs once, after the next refund list was read. */
    afterRefundList: null as (() => Promise<void>) | null,
    failNextAudit: false,
    refunds: [] as StubRefund[],
    sessions: [] as object[],
    portals: [] as object[],
    /** Subscriptions whose Founding-50 seat was asked back (#984). */
    seatReleases: [] as { id: string; status: string }[],
  },
  /** Like the SDK's lists: one page when awaited, all when iterated. */
  list: <T>(data: T[], { limit = 10 }: { limit?: number } = {}) =>
    Object.assign(
      Promise.resolve({
        data: data.slice(0, limit),
        has_more: data.length > limit,
      }),
      { [Symbol.asyncIterator]: () => data.values() },
    ),
}));

vi.mock("../../../billing/web/src/providers/stripe/sdk", async (orig) => {
  const actual = await orig<{ stripe: () => { webhooks: object } }>();
  const fake = {
    get webhooks() {
      return actual.stripe().webhooks;
    },
    subscriptions: {
      retrieve: (id: string, params?: { expand?: string[] }) => {
        const sub = stub.subscriptions.get(id)!;
        return Promise.resolve({
          ...sub,
          latest_invoice: params?.expand?.includes("latest_invoice")
            ? stub.invoices.get(sub.latest_invoice)
            : sub.latest_invoice,
        });
      },
    },
    invoices: {
      retrieve: (id: string) => Promise.resolve(stub.invoices.get(id)),
      listLineItems: (id: string) => list(stub.invoices.get(id)!.lines.data),
      /** Newest first; the read is over before `afterInvoiceList` runs. */
      list: async (params: {
        subscription: string;
        status?: string;
        limit?: number;
      }) => {
        const page = await list(
          [...stub.invoices.values()]
            .filter(
              (invoice) =>
                invoice.parent?.subscription_details.subscription ===
                  params.subscription &&
                (!params.status || invoice.status === params.status),
            )
            .map((invoice) => structuredClone(invoice))
            .reverse()
            .sort((a, b) => b.created - a.created),
          params,
        );
        const next = stub.afterInvoiceList;
        stub.afterInvoiceList = null;
        await next?.();
        return page;
      },
    },
    invoicePayments: {
      list: (params: {
        invoice?: string;
        payment?: { payment_intent: string };
        status?: string;
        limit?: number;
      }) =>
        list(
          [...stub.payments]
            .filter(
              ([pi, { invoice, status }]) =>
                (params.payment
                  ? pi === params.payment.payment_intent
                  : invoice === params.invoice) &&
                (!params.status || status === params.status),
            )
            .map(([pi, { invoice, status }]) => ({
              invoice,
              status,
              payment: { type: "payment_intent", payment_intent: pi },
            })),
          params,
        ),
    },
    refunds: {
      list: async function* (params: { payment_intent: string }) {
        yield* stub.refunds.filter(
          (r) => r.payment_intent === params.payment_intent,
        );
        const next = stub.afterRefundList;
        stub.afterRefundList = null;
        await next?.();
      },
    },
    prices: {
      list: () => Promise.resolve({ data: [{ id: "price_test_starter" }] }),
    },
    customers: { retrieve: (id: string) => Promise.resolve({ id }) },
    billingPortal: {
      sessions: {
        create: (params: object) => {
          stub.portals.push(params);
          return Promise.resolve({ url: "https://portal.test" });
        },
      },
    },
    checkout: {
      sessions: {
        list: () => list([]),
        create: (params: object) => {
          stub.sessions.push(params);
          return Promise.resolve({ id: "cs_test", url: "https://x.test" });
        },
      },
    },
  };
  return { stripe: () => fake };
});

/** The seats table belongs to founding-checkout.test.ts, which empties it. */
vi.mock("../../../billing/web/src/providers/stripe/founding", async (orig) => ({
  ...(await orig<object>()),
  releaseRefundedStripeSeat: ({ id, status }: StubSubscription) => {
    stub.seatReleases.push({ id, status });
    return Promise.resolve();
  },
}));

/** The audit write is the last step of a refund's transaction. */
vi.mock("../modules/billing/audit", async (orig) => {
  const actual = await orig<{
    auditPaymentEvent: (...args: unknown[]) => Promise<void>;
  }>();
  return {
    ...actual,
    auditPaymentEvent: async (...args: unknown[]) => {
      await actual.auditPaymentEvent(...args);
      if (!stub.failNextAudit) return;
      stub.failNextAudit = false;
      throw new Error("database went away");
    },
  };
});

const { appRouter } = await import("../index");
const { resolveBillingStatus, resolveWorkspaceEntitlements } =
  await import("../modules/billing/entitlements");
const web = await import("@workspace/billing-web/server");

const WEBHOOK_SECRET = "whsec_ci_not_a_real_secret";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const DAY = 24 * 60 * 60;
const PRICE = 9_900;
const now = () => Math.floor(Date.now() / 1000);
const orgIds: string[] = [];
let n = 0;

const deliver = async (type: string, object: object, status = 200) => {
  const payload = JSON.stringify({
    id: `evt_${crypto.randomUUID()}`,
    object: "event",
    type,
    data: { object },
  });
  const t = now();
  const v1 = createHmac("sha256", WEBHOOK_SECRET)
    .update(`${t}.${payload}`)
    .digest("hex");
  const res = await appRouter.request(
    "http://localhost:3000/api/billing/webhook/stripe",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": `t=${t},v1=${v1}`,
      },
      body: payload,
    },
  );
  expect(res.status).toBe(status);
};

/** A workspace with a Stripe customer; nothing bought yet. */
const createWorkspace = async () => {
  const id = `stripe-refund-${RUN_ID}-${++n}`;
  orgIds.push(id);
  await db
    .insert(organization)
    .values({ id, name: id, slug: id, createdAt: new Date() });
  const externalId = `cus_${id}`;
  await db
    .insert(customer)
    .values({ referenceId: id, externalId, provider: "stripe" });
  return { id, customerId: externalId, subId: `sub_${id}` };
};
type Workspace = Awaited<ReturnType<typeof createWorkspace>>;

/** Stripe bills the subscription; `payments` are the intents that paid. */
const bill = (
  ws: Workspace,
  {
    start,
    lineStart = start,
    paidAt = lineStart,
    amount = PRICE,
    total = amount,
    payments = 1,
    subId = ws.subId,
  }: {
    start: number;
    lineStart?: number;
    /** Null: the invoice is still a draft. */
    paidAt?: number | null;
    amount?: number;
    /** More than `amount`: the rest was paid from the customer's credit. */
    total?: number;
    payments?: number;
    subId?: string;
  },
) => {
  const id = `in_${ws.id}_${++n}`;
  const end = start + 30 * DAY;
  stub.invoices.set(id, {
    id,
    created: lineStart,
    customer: ws.customerId,
    currency: "usd",
    status: paidAt === null ? "draft" : "paid",
    total,
    amount_paid: paidAt === null ? 0 : amount,
    status_transitions: { paid_at: paidAt },
    parent: { subscription_details: { subscription: subId } },
    lines: { has_more: false, data: [{ period: { start: lineStart, end } }] },
  });
  stub.subscriptions.set(subId, {
    id: subId,
    customer: ws.customerId,
    status: "active",
    latest_invoice: id,
    cancel_at: null,
    cancel_at_period_end: false,
    trial_start: null,
    trial_end: null,
    items: {
      data: [
        {
          current_period_start: start,
          current_period_end: end,
          price: { metadata: { variant_id: "starter-month-usd" } },
        },
      ],
    },
  });
  const intents = Array.from({ length: payments }, () => `pi_${++n}_${RUN_ID}`);
  for (const intent of intents) {
    stub.payments.set(intent, { invoice: id, status: "paid" });
  }
  return { id, payment: intents[0]!, intents };
};

const pay = (invoiceId: string, paidAt = now()) =>
  Object.assign(stub.invoices.get(invoiceId)!, {
    status: "paid",
    amount_paid: PRICE,
    status_transitions: { paid_at: paidAt },
  });

const sync = (ws: Workspace, type = "customer.subscription.updated") =>
  deliver(type, { id: ws.subId, customer: ws.customerId });

const addRefund = (
  payment: string,
  amount = PRICE,
  { status = "succeeded", created = now() } = {},
) => {
  const refund: StubRefund = {
    id: `re_${++n}_${RUN_ID}`,
    object: "refund",
    payment_intent: payment,
    amount,
    status,
    created,
  };
  stub.refunds.push(refund);
  return refund;
};

const refund = async (...args: Parameters<typeof addRefund>) => {
  const created = addRefund(...args);
  await deliver("refund.created", created);
  return created;
};

const billing = async (ws: Workspace) => {
  const { customers, plan } = await resolveWorkspaceEntitlements(ws.id);
  return { plan, ...(await resolveBillingStatus(customers, plan)) };
};
const audits = (ws: Workspace) =>
  db
    .select()
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, ws.id),
        eq(auditEvent.action, "billing.payment.refunded"),
      ),
    );
const attempts = (ws: Workspace) =>
  db.select().from(paymentAttempt).where(eq(paymentAttempt.referenceId, ws.id));
const rows = async (ws: Workspace) => {
  const { customers } = await resolveWorkspaceEntitlements(ws.id);
  return customers.flatMap((c) => c.subscriptions);
};
const ledger = (ws: Workspace) =>
  db
    .select()
    .from(paymentEvent)
    .where(eq(paymentEvent.referenceId, ws.id))
    .orderBy(paymentEvent.refundedTotal);

/** A workspace on a paid plan, in a period that began five days ago. */
const subscribed = async (
  options: { payments?: number; amount?: number; total?: number } = {},
) => {
  const ws = await createWorkspace();
  const start = now() - 5 * DAY;
  const invoice = bill(ws, { start, ...options });
  await sync(ws, "customer.subscription.created");
  expect(await billing(ws)).toMatchObject({
    plan: "starter",
    status: "active",
  });
  return { ws, start, invoice };
};

const ACTIVE = { plan: "starter", status: "active" };
const REFUNDED = { plan: "free", status: "refunded" };

afterAll(async () => {
  if (!orgIds.length) return;
  await db
    .delete(paymentAttempt)
    .where(inArray(paymentAttempt.referenceId, orgIds));
  await db
    .delete(paymentEvent)
    .where(inArray(paymentEvent.referenceId, orgIds));
  await db.delete(customer).where(inArray(customer.referenceId, orgIds));
  await db.delete(organization).where(inArray(organization.id, orgIds));
});

describe("Stripe refunds in billing status (#980)", () => {
  it("a full refund ends the paid period: refunded, free plan, one audit row", async () => {
    const { ws, invoice } = await subscribed();
    await refund(invoice.payment);

    const state = await billing(ws);
    expect(state).toMatchObject(REFUNDED);
    expect(new Date(state.periodEndsAt!).getTime()).toBeLessThanOrEqual(
      Date.now(),
    );
    expect(await attempts(ws)).toMatchObject([
      {
        provider: "stripe",
        status: "refunded",
        amount: PRICE,
        refundedAmount: PRICE,
        providerInvoiceId: invoice.id,
      },
    ]);
    // Out of scope for Stripe: no ZATCA credit note.
    expect(
      await db
        .select({ id: taxCreditNote.id })
        .from(taxCreditNote)
        .where(eq(taxCreditNote.referenceId, ws.id)),
    ).toHaveLength(0);
    const rows = await audits(ws);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorType: "webhook",
      diff: {
        provider: "stripe",
        paymentId: invoice.payment,
        amount: PRICE,
        refundedTotal: PRICE,
        periodEffect: "ended",
      },
    });
  });

  it("a partial refund is recorded and audited; the plan goes on", async () => {
    const { ws, invoice } = await subscribed();
    await refund(invoice.payment, 3_000);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    expect(await attempts(ws)).toMatchObject([
      { status: "partially_refunded", refundedAmount: 3_000 },
    ]);
    expect(await audits(ws)).toMatchObject([
      { diff: { amount: 3_000, periodEffect: "none" } },
    ]);
  });

  it("partial refunds that add up to the payment end the plan", async () => {
    const { ws, invoice } = await subscribed();
    await refund(invoice.payment, 3_000);
    await refund(invoice.payment, PRICE - 3_000);
    expect(await billing(ws)).toMatchObject(REFUNDED);
    expect(await ledger(ws)).toMatchObject([
      { amount: 3_000, refundedTotal: 3_000, periodEffect: "none" },
      { amount: PRICE - 3_000, refundedTotal: PRICE, periodEffect: "ended" },
    ]);
  });

  it("a redelivered or concurrent refund event changes nothing more", async () => {
    const { ws, invoice } = await subscribed();
    const event = addRefund(invoice.payment);
    await Promise.all([
      deliver("refund.created", event),
      deliver("refund.updated", event),
    ]);
    const before = [await attempts(ws), await billing(ws)];
    await deliver("refund.created", event);
    expect([await attempts(ws), await billing(ws)]).toEqual(before);
    expect(await ledger(ws)).toHaveLength(1);
    expect(await audits(ws)).toHaveLength(1);
  });

  it("a pending refund counts only once it succeeds; a failed one never", async () => {
    const { ws, invoice } = await subscribed();
    const failed = await refund(invoice.payment, PRICE, { status: "pending" });
    expect(await billing(ws)).toMatchObject(ACTIVE);
    failed.status = "failed";
    await deliver("refund.updated", failed);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    expect(await audits(ws)).toHaveLength(0);

    const retried = await refund(invoice.payment, PRICE, { status: "pending" });
    retried.status = "succeeded";
    await deliver("refund.updated", retried);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("a refund of an old invoice never ends the current period", async () => {
    const ws = await createWorkspace();
    const old = bill(ws, { start: now() - 35 * DAY });
    await sync(ws, "customer.subscription.created");
    bill(ws, { start: now() - 5 * DAY });
    // The renewal's own event has not arrived: the refund comes first.
    await refund(old.payment);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    expect(await audits(ws)).toMatchObject([
      { diff: { periodEffect: "none" } },
    ]);

    // A later ordinary end is `expired`, not blamed on that old refund.
    stub.subscriptions.get(ws.subId)!.status = "canceled";
    await sync(ws, "customer.subscription.deleted");
    expect(await billing(ws)).toMatchObject({
      plan: "free",
      status: "expired",
    });
  });

  it("a refund that arrives before the subscription's own events still ends it", async () => {
    const ws = await createWorkspace();
    const invoice = bill(ws, { start: now() - 60 });
    await refund(invoice.payment);
    expect(await billing(ws)).toMatchObject(REFUNDED);
    await sync(ws, "customer.subscription.created");
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("subscription events, a cancel included, do not undo a refund", async () => {
    const { ws, invoice } = await subscribed();
    await refund(invoice.payment);
    const ended = await billing(ws);
    await sync(ws);
    expect(await billing(ws)).toEqual(ended);
    stub.subscriptions.get(ws.subId)!.status = "canceled";
    await sync(ws, "customer.subscription.deleted");
    expect(await billing(ws)).toEqual(ended);
  });

  it("a refund after the subscription was cancelled in Stripe shows refunded", async () => {
    const { ws, invoice } = await subscribed();
    stub.subscriptions.get(ws.subId)!.status = "canceled";
    await sync(ws, "customer.subscription.deleted");
    await refund(invoice.payment);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("offers the Founding-50 seat back on a refund, and again once cancelled (#984)", async () => {
    const { ws, invoice } = await subscribed();
    const releases = () =>
      stub.seatReleases.filter(({ id }) => id === ws.subId);
    expect(releases()).toEqual([]);
    await refund(invoice.payment);
    stub.subscriptions.get(ws.subId)!.status = "canceled";
    await sync(ws, "customer.subscription.deleted");
    expect(releases().map(({ status }) => status)).toEqual([
      "active",
      "canceled",
    ]);
  });

  it("a discounted (Founding-50) payment is fully refunded at what was paid", async () => {
    const { ws, invoice } = await subscribed({ amount: PRICE / 2 });
    await refund(invoice.payment, PRICE / 2);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("a renewal restores the plan when it is paid, not before", async () => {
    const { ws, invoice } = await subscribed();
    const event = await refund(invoice.payment, PRICE, {
      created: now() - 2 * DAY,
    });
    const renewal = bill(ws, { start: now() - DAY, paidAt: null });
    await sync(ws);
    expect(await billing(ws)).toMatchObject(REFUNDED);

    pay(renewal.id);
    await deliver("invoice.paid", stub.invoices.get(renewal.id)!);
    expect(await billing(ws)).toMatchObject(ACTIVE);

    // The old refund redelivered, then an ordinary cancel at the end.
    await deliver("refund.updated", event);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    stub.subscriptions.get(ws.subId)!.status = "canceled";
    await sync(ws, "customer.subscription.deleted");
    expect(await billing(ws)).toMatchObject({
      plan: "free",
      status: "expired",
    });
  });

  it("a zero-amount invoice restores a new period, never the refunded one", async () => {
    const { ws, start, invoice } = await subscribed();
    await refund(invoice.payment, PRICE, { created: now() - 2 * DAY });
    // A downgrade in the portal: a credit, nothing paid.
    bill(ws, { start, lineStart: now() - DAY, amount: 0, payments: 0 });
    await sync(ws);
    expect(await billing(ws)).toMatchObject(REFUNDED);
    // A renewal covered in full by a coupon or the customer's credit.
    bill(ws, { start: now() - 60, amount: 0, payments: 0 });
    await sync(ws);
    expect(await billing(ws)).toMatchObject(ACTIVE);
  });

  it("an upgrade's own refund keeps the plan while its period stays paid", async () => {
    const { ws, start, invoice } = await subscribed();
    const upgrade = bill(ws, { start, lineStart: now() - DAY, amount: 5_000 });
    await sync(ws);
    await refund(upgrade.payment, 5_000);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    const second = bill(ws, { start, lineStart: now() - 60, amount: 6_000 });
    await refund(second.payment, 6_000);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    // The period's own invoice then goes too.
    await refund(invoice.payment);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("a plan change paid after the refund restores the plan until refunded too", async () => {
    const { ws, start, invoice } = await subscribed();
    await refund(invoice.payment, PRICE, { created: now() - 2 * DAY });
    const change = bill(ws, { start, lineStart: now() - DAY, amount: 5_000 });
    await deliver("invoice.paid", stub.invoices.get(change.id)!);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    await refund(change.payment, 5_000);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("an invoice paid by two payments is refunded only when both are", async () => {
    const { ws, invoice } = await subscribed({ payments: 2 });
    await refund(invoice.intents[0]!, 4_000);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    await refund(invoice.intents[1]!, PRICE - 4_000);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("ignores refunds of payments that are not a known workspace's subscription", async () => {
    const { ws, invoice } = await subscribed();
    await refund("pi_no_invoice");
    stub.invoices.get(invoice.id)!.parent = null; // a one-off invoice
    await refund(invoice.payment);
    expect(await billing(ws)).toMatchObject(ACTIVE);

    const stranger = bill(
      { id: "stranger", customerId: "cus_unknown", subId: "sub_unknown" },
      { start: now() },
    );
    await refund(stranger.payment);
    expect(await attempts(ws)).toHaveLength(0);
  });

  it("blocks a second checkout while the refunded subscription would still renew", async () => {
    const { ws, start, invoice } = await subscribed();
    await refund(invoice.payment);
    const buy = () =>
      web.checkout({
        user: { id: "u", email: "owner@example.com" },
        referenceId: ws.id,
        variant: { id: "starter-month-usd" },
        redirect: { success: "https://s.test", cancel: "https://c.test" },
      });
    const before = stub.sessions.length;
    await expect(buy()).rejects.toMatchObject({
      status: 409,
      code: "billing:error.refundedSubscriptionRenews",
    });
    expect(stub.sessions).toHaveLength(before);

    // Cancelled in Stripe (here at the period's end): it never bills again.
    stub.subscriptions.get(ws.subId)!.cancel_at = start + 30 * DAY;
    await sync(ws);
    expect(await billing(ws)).toMatchObject(REFUNDED);
    expect(await buy()).toEqual({ url: "https://x.test" });

    const again = { ...ws, subId: `${ws.subId}_again` };
    bill(again, { start: now() });
    await sync(again, "customer.subscription.created");
    expect(await billing(ws)).toMatchObject(ACTIVE);
    // The old subscription's end does not touch the new one.
    stub.subscriptions.get(ws.subId)!.status = "canceled";
    await sync(ws, "customer.subscription.deleted");
    expect(await billing(ws)).toMatchObject(ACTIVE);
  });

  it("a refund taken back gives the plan back, and a new one ends it again", async () => {
    const { ws, invoice } = await subscribed();
    const first = await refund(invoice.payment);
    expect(await billing(ws)).toMatchObject(REFUNDED);

    first.status = "canceled";
    await deliver("refund.failed", first);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    expect(await attempts(ws)).toMatchObject([
      { status: "paid", refundedAmount: 0, subscriptionId: null },
    ]);
    expect(await audits(ws)).toHaveLength(1);

    // The same total as before, but money returned anew.
    await refund(invoice.payment);
    expect(await billing(ws)).toMatchObject(REFUNDED);
    expect(await audits(ws)).toHaveLength(2);
  });

  it("last month's refund does not end a period that was bought back", async () => {
    const ws = await createWorkspace();
    const start = now() - 5 * DAY;
    const old = bill(ws, { start: start - 30 * DAY });
    const current = bill(ws, { start });
    await sync(ws, "customer.subscription.created");
    await refund(current.payment, PRICE, { created: now() - 2 * DAY });
    const change = bill(ws, { start, lineStart: now() - DAY, amount: 5_000 });
    await deliver("invoice.paid", stub.invoices.get(change.id)!);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    await refund(old.payment);
    expect(await billing(ws)).toMatchObject(ACTIVE);
  });

  it("refunding a second plan change keeps the first, still paid one", async () => {
    const { ws, start, invoice } = await subscribed();
    await refund(invoice.payment, PRICE, { created: now() - 3 * DAY });
    const change = bill(ws, {
      start,
      lineStart: now() - 2 * DAY,
      amount: 5_000,
    });
    await deliver("invoice.paid", stub.invoices.get(change.id)!);
    const second = bill(ws, { start, lineStart: now() - DAY, amount: 6_000 });
    await deliver("invoice.paid", stub.invoices.get(second.id)!);
    await refund(second.payment, 6_000);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    await refund(change.payment, 5_000);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("a plan change paid before the refund does not keep the plan", async () => {
    const { ws, start, invoice } = await subscribed();
    bill(ws, { start, lineStart: now() - 2 * DAY, amount: 5_000 });
    await sync(ws);
    await refund(invoice.payment);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("a refund event that comes after a new payment ends nothing", async () => {
    const { ws, start, invoice } = await subscribed();
    const event = addRefund(invoice.payment, PRICE, {
      created: now() - 2 * DAY,
    });
    const change = bill(ws, { start, lineStart: now() - DAY, amount: 5_000 });
    await deliver("invoice.paid", stub.invoices.get(change.id)!);
    await deliver("refund.created", event);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    expect(await attempts(ws)).toMatchObject([{ status: "refunded" }]);
  });

  it("a refund event that comes while the renewal is a draft still ends the plan", async () => {
    const { ws, invoice } = await subscribed();
    const event = addRefund(invoice.payment, PRICE, {
      created: now() - 2 * DAY,
    });
    bill(ws, { start: now() - 60, paidAt: null });
    await sync(ws);
    await deliver("refund.created", event);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("a paid renewal counts behind a newer unpaid invoice", async () => {
    const { ws, invoice } = await subscribed();
    await refund(invoice.payment, PRICE, { created: now() - 2 * DAY });
    const start = now() - DAY;
    const renewal = bill(ws, { start });
    bill(ws, { start, lineStart: now() - 60, paidAt: null });
    await deliver("invoice.paid", stub.invoices.get(renewal.id)!);
    expect(await billing(ws)).toMatchObject(ACTIVE);
  });

  it("finds the plan's line behind more than ten others", async () => {
    const { ws, invoice } = await subscribed();
    const stored = stub.invoices.get(invoice.id)!;
    const line = stored.lines.data[0]!;
    const listed = Array.from({ length: 11 }, () => ({
      period: { start: line.period.start - DAY, end: line.period.start },
    }));
    // The invoice embeds ten lines; `listLineItems` has the rest.
    stub.invoices.set(invoice.id, {
      ...stored,
      lines: { has_more: true, data: [...listed, line] },
    });
    await refund(invoice.payment);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("reads Stripe again when a payment lands between its read and its write", async () => {
    const { ws, start, invoice } = await subscribed();
    stub.afterInvoiceList = async () => {
      const change = bill(ws, { start, lineStart: now(), amount: 5_000 });
      await deliver("invoice.paid", stub.invoices.get(change.id)!);
    };
    await refund(invoice.payment, PRICE, { created: now() - DAY });
    expect(await billing(ws)).toMatchObject(ACTIVE);
    expect(await audits(ws)).toHaveLength(1);
  });

  it("a failure rolls everything back, and Stripe's retry succeeds", async () => {
    const { ws, invoice } = await subscribed();
    const event = addRefund(invoice.payment);
    stub.failNextAudit = true;
    await deliver("refund.created", event, 500);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    expect(await attempts(ws)).toHaveLength(0);
    expect(await ledger(ws)).toHaveLength(0);
    expect(await audits(ws)).toHaveLength(0);

    await deliver("refund.created", event);
    expect(await billing(ws)).toMatchObject(REFUNDED);
    expect(await audits(ws)).toHaveLength(1);
  });

  it("blocks deleting the workspace until the subscription is cancelled", async () => {
    const { ws, invoice } = await subscribed();
    await refund(invoice.payment);
    const mayBill = async () => {
      const { customers } = await resolveWorkspaceEntitlements(ws.id);
      return customers
        .flatMap((c) => c.subscriptions)
        .some(canSubscriptionStillBill);
    };
    expect(await mayBill()).toBe(true);
    stub.subscriptions.get(ws.subId)!.cancel_at_period_end = true;
    await sync(ws);
    expect(await mayBill()).toBe(false);
    // The customer changes their mind in the portal.
    stub.subscriptions.get(ws.subId)!.cancel_at_period_end = false;
    await sync(ws);
    expect(await mayBill()).toBe(true);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("a zero-amount first invoice does not hide a refunded upgrade", async () => {
    const { ws, start } = await subscribed({ amount: 0, payments: 0 });
    const lineStart = now() - DAY;
    const upgrade = bill(ws, { start, lineStart, amount: 5_000 });
    await sync(ws);
    await refund(upgrade.payment, 2_000);
    expect(await billing(ws)).toMatchObject(ACTIVE);
    await refund(upgrade.payment, 3_000);
    expect(await billing(ws)).toMatchObject(REFUNDED);
    const [row] = await rows(ws);
    // The plan's period, not the upgrade's part of it.
    expect(row!.periodStartsAt).toEqual(new Date(start * 1000));
  });

  it.each([
    ["with its coupon", "starter-month-usd", PRICE, true],
    ["after its coupon was removed", "starter-month-usd", 0, false],
    ["after a change of plan", "growth-month-usd", PRICE, false],
    ["at list price with a typed code", undefined, PRICE, false],
  ])(
    "records whether a refunded payment was founding: %s (#1081)",
    async (_, founding, discount, isFounding) => {
      const { ws, invoice } = await subscribed();
      const stored = stub.invoices.get(invoice.id)!;
      if (founding) stored.parent!.subscription_details.metadata = { founding };
      stored.total_discount_amounts = discount ? [{ amount: discount }] : [];
      await refund(invoice.payment);
      expect(await attempts(ws)).toMatchObject([
        { status: "refunded", founding: isFounding },
      ]);
    },
  );

  it("an upgrade's refund does not end a period paid from credit", async () => {
    const { ws, start } = await subscribed({
      amount: 0,
      total: PRICE,
      payments: 0,
    });
    const lineStart = now() - DAY;
    const upgrade = bill(ws, { start, lineStart, amount: 5_000 });
    await sync(ws);
    await refund(upgrade.payment, 5_000);
    expect(await billing(ws)).toMatchObject(ACTIVE);
  });

  it("an older read does not unlink the refund of a period that is over", async () => {
    const ws = await createWorkspace();
    const invoice = bill(ws, { start: now() - 40 * DAY });
    stub.subscriptions.get(ws.subId)!.status = "canceled";
    await sync(ws, "customer.subscription.deleted");
    await refund(invoice.payment, 1_000);
    // The sync reads the partial refund; the rest is refunded meanwhile.
    stub.afterRefundList = async () => {
      await refund(invoice.payment, PRICE - 1_000);
    };
    await sync(ws);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });

  it("twelve simultaneous events for one change all succeed", async () => {
    const { ws, invoice } = await subscribed();
    stub.subscriptions.get(ws.subId)!.status = "past_due";
    await Promise.all(Array.from({ length: 12 }, () => sync(ws)));
    expect(await rows(ws)).toMatchObject([{ status: "past_due" }]);

    const event = addRefund(invoice.payment);
    await Promise.all(
      Array.from({ length: 12 }, () => deliver("refund.updated", event)),
    );
    expect(await billing(ws)).toMatchObject(REFUNDED);
    expect(await ledger(ws)).toHaveLength(1);
  });

  it("reads Stripe again when only another refund was recorded meanwhile", async () => {
    const { ws, invoice } = await subscribed();
    const first = addRefund(invoice.payment, 1_000);
    stub.afterInvoiceList = async () => {
      await refund(invoice.payment, 2_000);
    };
    await deliver("refund.created", first);
    expect(await attempts(ws)).toMatchObject([{ refundedAmount: 3_000 }]);
  });

  it("opens the portal's cancel page for an unpaid subscription", async () => {
    const { ws, invoice } = await subscribed();
    await refund(invoice.payment);
    const [row] = await rows(ws);
    const open = async (referenceId: string, cancelSubscriptionId?: string) => {
      await web.getBillingPortal({
        user: { id: "u", email: "owner@example.com" },
        redirectUrl: "https://app.test/billing",
        referenceId,
        cancelSubscriptionId,
      });
      return stub.portals.at(-1);
    };
    const plain = {
      customer: ws.customerId,
      return_url: "https://app.test/billing",
    };
    stub.subscriptions.get(ws.subId)!.status = "past_due";
    expect(await open(ws.id, row!.id)).toEqual({
      ...plain,
      flow_data: {
        type: "subscription_cancel",
        subscription_cancel: { subscription: ws.subId },
        after_completion: {
          type: "redirect",
          redirect: { return_url: "https://app.test/billing" },
        },
      },
    });
    // Without the wish to cancel, the portal is where the customer can pay.
    expect(await open(ws.id)).toEqual(plain);
    // Another workspace's subscription is never opened.
    const other = await createWorkspace();
    expect(await open(other.id, row!.id)).toEqual({
      ...plain,
      customer: other.customerId,
    });
    // Already set to cancel: nothing to cancel.
    stub.subscriptions.get(ws.subId)!.cancel_at_period_end = true;
    expect(await open(ws.id, row!.id)).toEqual(plain);
  });

  it("shows refunded although an older cancelled subscription ends later", async () => {
    const ws = await createWorkspace();
    const older = { ...ws, subId: `${ws.subId}_older` };
    bill(older, { start: now() - 10 * DAY });
    stub.subscriptions.get(older.subId)!.status = "canceled";
    await sync(older, "customer.subscription.deleted");
    const invoice = bill(ws, { start: now() - DAY });
    await sync(ws, "customer.subscription.created");
    await refund(invoice.payment);
    expect(await billing(ws)).toMatchObject(REFUNDED);
  });
});
