import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { count, desc, eq, inArray, sql } from "@workspace/db";
import {
  customer,
  foundingSeat,
  organization,
  paymentAttempt,
  paymentEvent,
  shopifyConnection,
  storeIdentity,
  subscription,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  FOUNDING_LOCK_TIMEOUT_MS,
  lockFoundingSeats,
} from "./founding-seat-lock";
import { createMoyasarSimulator } from "./moyasar-simulator";

import type { RenewalPriceChange } from "@workspace/billing-web/moyasar";

const SECRET = vi.hoisted(() => {
  const secret = "whsec_test_moyasar_0123456789";
  process.env.MOYASAR_SECRET_KEY = "sk_test_simulated";
  process.env.MOYASAR_WEBHOOK_SECRET = secret;
  return secret;
});

// Plan checkout ships off (`PAID_CHECKOUT_ENABLED`); this suite buys plans
// at the real catalog prices, VAT and Founding-50 offer.
vi.mock("@workspace/billing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/billing")>()),
  PAID_CHECKOUT_ENABLED: true,
}));

// Moyasar stays re-selectable after the Saudi CR (#839): pin it here.
/** Stripe for the seat release (#984): one subscription's paid invoices. */
const { stripeStub, list } = vi.hoisted(() => ({
  stripeStub: {
    invoices: [] as { id: string; total: number; amount_paid: number }[],
    /** Refunded amount, by invoice. */
    refunds: new Map<string, number>(),
    /** Every subscription of the customer. */
    subscriptions: [] as { id: string; status: string; metadata: object }[],
  },
  list: <T>(data: T[]) =>
    Object.assign(Promise.resolve({ data }), {
      [Symbol.asyncIterator]: () => data.values(),
    }),
}));
vi.mock("../../../billing/web/src/providers/stripe/sdk", () => {
  const fake = {
    checkout: {
      sessions: {
        list: ({ subscription: id }: { subscription: string }) =>
          list([{ id: `cs_${id}` }]),
      },
    },
    subscriptions: {
      list: () => list(stripeStub.subscriptions),
      retrieve: (id: string) =>
        Promise.resolve(stripeStub.subscriptions.find((s) => s.id === id)),
    },
    invoices: { list: () => list(stripeStub.invoices) },
    invoicePayments: {
      list: ({ invoice }: { invoice: string }) =>
        list([{ payment: { payment_intent: invoice } }]),
    },
    refunds: {
      list: ({ payment_intent: id }: { payment_intent: string }) =>
        list([
          {
            status: "succeeded",
            amount: stripeStub.refunds.get(id) ?? 0,
            created: 1,
          },
        ]),
    },
  };
  return { stripe: () => fake };
});

vi.mock("@workspace/billing-web/server", () =>
  import("./pin-moyasar").then((m) => m.moyasarServer()),
);
vi.mock("@workspace/billing-web/provider", () =>
  import("./pin-moyasar").then((m) => m.moyasarProvider()),
);

const { appRouter } = await import("../index");
const { renewMoyasarSubscriptions, strategy: moyasar } =
  await import("@workspace/billing-web/moyasar");
const { FOUNDING_OFFER, addVat, config, foundingPrice } =
  await import("@workspace/billing");
const { backfillStoreIdentities } =
  await import("../modules/billing/store-identity-backfill");

const ORIGIN = "http://localhost:3000";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const DAY_MS = 24 * 60 * 60 * 1000;
const orgIds: string[] = [];
const redirect = {
  success: `${ORIGIN}/billing/success`,
  cancel: `${ORIGIN}/billing/cancel`,
};
const sim = createMoyasarSimulator(globalThis.fetch);

/** A real SAR plan variant and its list price before VAT. */
const variantOf = (planId: string, interval: "month" | "year") => {
  const variant = config.plans
    .find((plan) => plan.id === planId)!
    .variants.find(
      (v) => !v.custom && v.model === "recurring" && v.interval === interval,
    )!;
  return { id: variant.id, cost: "cost" in variant ? variant.cost : 0 };
};
const STARTER_MONTH = variantOf("starter", "month");
const STARTER_YEAR = variantOf("starter", "year");
const GROWTH_MONTH = variantOf("growth", "month");
const listCharge = (v: { cost: number }) => addVat(v.cost);
const foundingCharge = (v: { cost: number }) => addVat(foundingPrice(v.cost));

const stripeFounding = await vi.importActual<{
  reserveStripeFounding: (
    referenceId: string,
    variantId: string,
    interval: "month",
  ) => Promise<{ planId: string } | null>;
  releaseRefundedStripeSeat: (subscription: object) => Promise<void>;
}>("../../../billing/web/src/providers/stripe/founding");

/**
 * A workspace; by default with one proven store identity of its own (a
 * seat needs one). `identities: []` for a workspace that proved none.
 */
const createOrg = async (
  label: string,
  identities: string[] = [`store-${label}`],
) => {
  const id = `fnd-${label}-${RUN_ID}`;
  await db.insert(organization).values({
    id,
    name: id,
    slug: id,
    createdAt: new Date(),
  });
  orgIds.push(id);
  if (identities.length) {
    await db.insert(storeIdentity).values(
      identities.map((identity) => ({
        workspaceId: id,
        identityHash: `${identity}-${RUN_ID}`,
      })),
    );
  }
  return id;
};

/** Checkout straight through the provider; returns the new attempt. */
const checkout = async (referenceId: string, variantId: string) => {
  await moyasar.checkout({
    referenceId,
    variant: { id: variantId },
    redirect,
    user: { id: referenceId, email: `${referenceId}@example.com` },
  } as Parameters<typeof moyasar.checkout>[0]);
  const [attempt] = await db
    .select()
    .from(paymentAttempt)
    .where(eq(paymentAttempt.referenceId, referenceId))
    .orderBy(desc(paymentAttempt.createdAt))
    .limit(1);
  return attempt!;
};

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

/** Pays the attempt's invoice; returns the paying payment id. */
const pay = async (attempt: { providerInvoiceId: string | null }) => {
  const payment = sim.pay(attempt.providerInvoiceId!);
  expect((await webhook(payment.id)).status).toBe(200);
  return payment.id;
};

const seatOf = async (workspaceId: string) =>
  (
    await db
      .select()
      .from(foundingSeat)
      .where(eq(foundingSeat.workspaceId, workspaceId))
  )[0] ?? null;

const seatCount = async () =>
  (await db.select({ n: count() }).from(foundingSeat))[0]!.n;

const renewalOf = async (subscriptionId: string) =>
  (
    await db
      .select()
      .from(paymentAttempt)
      .where(eq(paymentAttempt.renewsSubscriptionId, subscriptionId))
  )[0]!;

const periodOf = async (workspaceId: string) =>
  (
    await db
      .select({ sub: subscription })
      .from(subscription)
      .innerJoin(customer, eq(customer.id, subscription.customerId))
      .where(eq(customer.referenceId, workspaceId))
      .orderBy(desc(subscription.periodEndsAt))
      .limit(1)
  )[0]!.sub;

/** Fills every free seat but `leave` with started seats of new workspaces. */
const fillSeats = async (leave: number) => {
  const taken = new Set(
    (await db.select({ seat: foundingSeat.seat }).from(foundingSeat)).map(
      (row) => row.seat,
    ),
  );
  const free = Array.from({ length: FOUNDING_OFFER.stores }, (_, i) => i + 1)
    .filter((seat) => !taken.has(seat))
    .slice(leave);
  const now = new Date();
  for (const seat of free) {
    const workspaceId = await createOrg(`fill${seat}`);
    await db.insert(foundingSeat).values({
      seat,
      workspaceId,
      planId: "starter",
      reservedAt: now,
      startsAt: now,
      endsAt: new Date(now.getTime() + 730 * DAY_MS),
    });
  }
};

let unlock: () => Promise<void>;

beforeAll(async () => {
  unlock = await lockFoundingSeats();
  vi.stubGlobal("fetch", sim.fetch);
  // The 50 seats are global: start this suite from none (a test database;
  // every other suite that buys plans mocks the offer to 0 seats).
  await db.delete(foundingSeat);
}, FOUNDING_LOCK_TIMEOUT_MS);

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await db.delete(foundingSeat);
  await unlock();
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

describe("Founding-50 at checkout (#689)", () => {
  it("charges the founding price and starts a 24-month seat once paid", async () => {
    const org = await createOrg("month");
    const attempt = await checkout(org, STARTER_MONTH.id);
    expect(attempt.founding).toBe(true);
    expect(attempt.amount).toBe(foundingCharge(STARTER_MONTH));
    expect(attempt.amount).toBeLessThan(listCharge(STARTER_MONTH));
    expect(sim.invoices.get(attempt.providerInvoiceId!)?.amount).toBe(
      attempt.amount,
    );

    // Reserved, not started, until paid.
    const reserved = await seatOf(org);
    expect(reserved).toMatchObject({ planId: "starter", startsAt: null });
    expect(reserved?.attemptId).toBe(attempt.id);

    await pay(attempt);
    const seat = await seatOf(org);
    const period = await periodOf(org);
    expect(seat?.startsAt).toEqual(period.periodStartsAt);
    const endsAt = new Date(period.periodStartsAt);
    endsAt.setUTCMonth(endsAt.getUTCMonth() + 24);
    expect(seat?.endsAt?.getTime()).toBeGreaterThanOrEqual(
      endsAt.getTime() - 3 * DAY_MS,
    );
    expect(seat?.endsAt?.getTime()).toBeLessThanOrEqual(endsAt.getTime());

    // A second checkout on the same plan (monthly -> yearly) stays founding
    // and keeps the original start; another plan is at list price.
    const year = await checkout(org, STARTER_YEAR.id);
    expect(year.amount).toBe(foundingCharge(STARTER_YEAR));
    const growth = await checkout(org, GROWTH_MONTH.id);
    expect(growth).toMatchObject({
      founding: false,
      amount: listCharge(GROWTH_MONTH),
    });
    expect((await seatOf(org))?.startsAt).toEqual(seat?.startsAt);
  });

  it("annual plans: the founding year is the year's price with 50% off", async () => {
    const org = await createOrg("year");
    const attempt = await checkout(org, STARTER_YEAR.id);
    expect(attempt).toMatchObject({
      founding: true,
      interval: "year",
      amount: foundingCharge(STARTER_YEAR),
    });
    expect(foundingPrice(STARTER_YEAR.cost)).toBe(
      foundingPrice(STARTER_MONTH.cost) * 10,
    );
    await pay(attempt);
    expect((await seatOf(org))?.startsAt).not.toBeNull();
  });

  it("renewals: founding inside the 24 months, list price (with notice) after", async () => {
    const org = await createOrg("renew");
    const yearOrg = await createOrg("renewyear");
    await pay(await checkout(org, STARTER_MONTH.id));
    await pay(await checkout(yearOrg, STARTER_YEAR.id));
    const notices: RenewalPriceChange[] = [];
    const renew = (now: Date) =>
      renewMoyasarSubscriptions({
        returnUrl: `${ORIGIN}/billing`,
        referenceIds: [org, yearOrg],
        onPriceChange: (notice) => {
          notices.push(notice);
          return Promise.resolve();
        },
        now: () => now,
      });

    const month = await periodOf(org);
    const year = await periodOf(yearOrg);
    // The 23rd renewal of a 24-month window: still founding.
    await db
      .update(foundingSeat)
      .set({ endsAt: new Date(month.periodEndsAt.getTime() + 30 * DAY_MS) })
      .where(eq(foundingSeat.workspaceId, org));
    await renew(new Date(month.periodEndsAt.getTime() - DAY_MS));
    const inside = await renewalOf(month.id);
    expect(inside).toMatchObject({
      founding: true,
      amount: foundingCharge(STARTER_MONTH),
    });
    expect(notices).toHaveLength(0);

    // The 24th period ends the window: the next one is at list price, and
    // the payer is told before it can be paid. A period starting within
    // days of the end (month-end clamping drift) is not a 25th month.
    await db.delete(paymentAttempt).where(eq(paymentAttempt.id, inside.id));
    await db
      .update(foundingSeat)
      .set({ endsAt: new Date(month.periodEndsAt.getTime() + 3 * DAY_MS) })
      .where(eq(foundingSeat.workspaceId, org));
    await renew(new Date(month.periodEndsAt.getTime() - DAY_MS));
    const after = await renewalOf(month.id);
    expect(after).toMatchObject({
      founding: false,
      amount: listCharge(STARTER_MONTH),
    });
    expect(notices).toEqual([
      expect.objectContaining({
        referenceId: org,
        previousAmount: foundingCharge(STARTER_MONTH),
        amount: listCharge(STARTER_MONTH),
      }),
    ]);

    // An annual founding seat renews its second year at the founding price.
    await renew(new Date(year.periodEndsAt.getTime() - DAY_MS));
    expect(await renewalOf(year.id)).toMatchObject({
      founding: true,
      interval: "year",
      amount: foundingCharge(STARTER_YEAR),
    });
  });

  it("is refused at and after the 2027-02-01 Riyadh deadline, kept by seat holders", async () => {
    const holder = await createOrg("holder");
    await pay(await checkout(holder, STARTER_MONTH.id));
    const before = await createOrg("before");
    const at = await createOrg("at");

    // 2027-02-01 00:00 in Riyadh (UTC+3) is 2027-01-31 21:00 UTC.
    expect(FOUNDING_OFFER.signBefore.toISOString()).toBe(
      "2027-01-31T21:00:00.000Z",
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-31T20:59:59.999Z"));
    expect((await checkout(before, STARTER_MONTH.id)).founding).toBe(true);

    vi.setSystemTime(FOUNDING_OFFER.signBefore);
    const late = await checkout(at, STARTER_MONTH.id);
    expect(late).toMatchObject({
      founding: false,
      amount: listCharge(STARTER_MONTH),
    });
    expect(await seatOf(at)).toBeNull();
    // A store that already holds a seat keeps its price after the deadline.
    expect((await checkout(holder, STARTER_MONTH.id)).founding).toBe(true);
    // A reservation not paid by the deadline is not renewed by a new one.
    expect((await checkout(before, STARTER_MONTH.id)).founding).toBe(false);
  });

  it("releases the seat of a failed invoice, an expired reservation and a refunded payment", async () => {
    const failed = await createOrg("failed");
    sim.failNext("/invoices", 500);
    await expect(checkout(failed, STARTER_MONTH.id)).rejects.toMatchObject({
      code: "billing:error.checkout",
    });
    expect(await seatOf(failed)).toBeNull();

    // An abandoned checkout's reservation is freed once its invoice can no
    // longer be paid; the next checkout reclaims the seat.
    const abandoned = await createOrg("abandoned");
    await checkout(abandoned, STARTER_MONTH.id);
    await db
      .update(foundingSeat)
      .set({ reservedAt: new Date(Date.now() - 2 * DAY_MS) })
      .where(eq(foundingSeat.workspaceId, abandoned));
    await checkout(await createOrg("next"), STARTER_MONTH.id);
    expect(await seatOf(abandoned)).toBeNull();

    // A fully refunded founding payment gives the seat back.
    const refunded = await createOrg("refunded");
    const attempt = await checkout(refunded, STARTER_MONTH.id);
    const paymentId = await pay(attempt);
    expect((await seatOf(refunded))?.startsAt).not.toBeNull();
    sim.refund(paymentId, attempt.amount);
    expect((await webhook(paymentId, "payment_refunded")).status).toBe(200);
    expect(await seatOf(refunded)).toBeNull();
  });

  it("needs a proven store identity; one business holds one seat", async () => {
    // No connected, verified store: list price, no seat.
    const anonymous = await createOrg("anon", []);
    expect(await checkout(anonymous, STARTER_MONTH.id)).toMatchObject({
      founding: false,
      amount: listCharge(STARTER_MONTH),
    });
    expect(await seatOf(anonymous)).toBeNull();

    // The same store proven in a second workspace: list price there.
    const first = await createOrg("biz-a", ["biz"]);
    const second = await createOrg("biz-b", ["biz"]);
    expect((await checkout(first, STARTER_MONTH.id)).founding).toBe(true);
    expect((await checkout(second, STARTER_MONTH.id)).founding).toBe(false);

    // Overlapping identities (a Salla store and a WhatsApp number, one of
    // them also in another workspace): still one seat.
    const multi = await createOrg("multi", ["m-salla", "m-phone"]);
    const overlap = await createOrg("overlap", ["m-phone", "o-zid"]);
    expect((await checkout(multi, STARTER_MONTH.id)).founding).toBe(true);
    expect((await checkout(overlap, STARTER_MONTH.id)).founding).toBe(false);

    // Two workspaces of one store racing: one seat.
    const racers = [
      await createOrg("twin-a", ["twin"]),
      await createOrg("twin-b", ["twin"]),
    ];
    const raced = await Promise.all(
      racers.map((org) => checkout(org, STARTER_MONTH.id)),
    );
    expect(raced.filter((attempt) => attempt.founding)).toHaveLength(1);

    // A started seat outlives its workspace: the store cannot claim again.
    const gone = await createOrg("gone", ["gone-store"]);
    await pay(await checkout(gone, STARTER_MONTH.id));
    await db.delete(organization).where(eq(organization.id, gone));
    const [kept] = await db
      .select()
      .from(foundingSeat)
      .where(eq(foundingSeat.identityHash, `gone-store-${RUN_ID}`));
    expect(kept).toMatchObject({ workspaceId: null });
    expect(kept?.startsAt).not.toBeNull();
    const again = await createOrg("gone-again", ["gone-store"]);
    expect((await checkout(again, STARTER_MONTH.id)).founding).toBe(false);
  });

  it("a store connected before #690 claims a seat once backfilled (#693)", async () => {
    const legacy = await createOrg("legacy", []);
    await db
      .insert(shopifyConnection)
      .values({ workspaceId: legacy, shop: `legacy-${RUN_ID}.myshopify.com` });
    expect((await checkout(legacy, STARTER_MONTH.id)).founding).toBe(false);

    const backfill = () => backfillStoreIdentities({ workspaceIds: [legacy] });
    expect(await backfill()).toMatchObject({ connections: 1, recorded: 1 });
    expect(await backfill()).toMatchObject({ recorded: 0, alreadyRecorded: 1 });

    expect(await checkout(legacy, STARTER_MONTH.id)).toMatchObject({
      founding: true,
      amount: foundingCharge(STARTER_MONTH),
    });
    expect(await seatOf(legacy)).not.toBeNull();
  });

  it("never extends a reservation: a repeat checkout keeps its deadline", async () => {
    const org = await createOrg("squat");
    const first = await checkout(org, STARTER_MONTH.id);
    const reserved = (await seatOf(org))!.reservedAt;
    const firstExpiry = sim.invoices.get(first.providerInvoiceId!)!.expired_at;

    await db
      .update(foundingSeat)
      .set({ reservedAt: new Date(reserved.getTime() - 20 * 60 * 60 * 1000) })
      .where(eq(foundingSeat.workspaceId, org));
    const repeat = await checkout(org, STARTER_MONTH.id);
    expect(repeat.founding).toBe(true);
    // Payable only until the (moved) first reservation's invoice deadline.
    const repeatExpiry = new Date(
      sim.invoices.get(repeat.providerInvoiceId!)!.expired_at!,
    ).getTime();
    expect(repeatExpiry).toBeLessThan(new Date(firstExpiry!).getTime());
    expect(repeatExpiry).toBe(
      reserved.getTime() - 20 * 60 * 60 * 1000 + DAY_MS,
    );
    expect((await seatOf(org))!.reservedAt.getTime()).toBe(
      reserved.getTime() - 20 * 60 * 60 * 1000,
    );

    // Close to the reservation's end: no new founding invoice on it.
    await db
      .update(foundingSeat)
      .set({ reservedAt: new Date(Date.now() - DAY_MS + 5 * 60 * 1000) })
      .where(eq(foundingSeat.workspaceId, org));
    expect((await checkout(org, STARTER_MONTH.id)).founding).toBe(false);

    // Lapsed: released; the store queues again with a fresh reservation.
    await db
      .update(foundingSeat)
      .set({ reservedAt: new Date(Date.now() - 2 * DAY_MS) })
      .where(eq(foundingSeat.workspaceId, org));
    const requeued = await checkout(org, STARTER_MONTH.id);
    expect(requeued.founding).toBe(true);
    expect(Date.now() - (await seatOf(org))!.reservedAt.getTime()).toBeLessThan(
      60_000,
    );
  });

  it("strict 24 months: a period that would end past the window is at list price", async () => {
    const org = await createOrg("late-switch");
    await pay(await checkout(org, STARTER_MONTH.id));
    // Six months of the window left.
    await db
      .update(foundingSeat)
      .set({ endsAt: new Date(Date.now() + 182 * DAY_MS) })
      .where(eq(foundingSeat.workspaceId, org));
    expect(await checkout(org, STARTER_YEAR.id)).toMatchObject({
      founding: false,
      amount: listCharge(STARTER_YEAR),
    });
    expect((await checkout(org, STARTER_MONTH.id)).founding).toBe(true);
    // Under a month left (beyond the 7-day margin): list price.
    await db
      .update(foundingSeat)
      .set({ endsAt: new Date(Date.now() + 20 * DAY_MS) })
      .where(eq(foundingSeat.workspaceId, org));
    expect((await checkout(org, STARTER_MONTH.id)).founding).toBe(false);
  });

  it("refunds: found by payment after the workspace is gone, rebound when another is kept, open founding renewals canceled", async () => {
    // A failed repeat checkout keeps the reservation an earlier, still
    // payable invoice rests on.
    const repeat = await createOrg("repeat");
    const payable = await checkout(repeat, STARTER_MONTH.id);
    sim.failNext("/invoices", 500);
    await expect(checkout(repeat, STARTER_MONTH.id)).rejects.toMatchObject({
      code: "billing:error.checkout",
    });
    expect(await seatOf(repeat)).toMatchObject({
      attemptId: payable.id,
      startsAt: null,
    });

    // Both founding payments refunded: the seat is freed (no leak).
    const twice = await createOrg("twice");
    const a = await checkout(twice, STARTER_MONTH.id);
    const aPayment = await pay(a);
    const b = await checkout(twice, STARTER_YEAR.id);
    const bPayment = await pay(b);
    sim.refund(aPayment, a.amount);
    expect((await webhook(aPayment, "payment_refunded")).status).toBe(200);
    expect(await seatOf(twice)).toMatchObject({ attemptId: b.id });
    sim.refund(bPayment, b.amount);
    expect((await webhook(bPayment, "payment_refunded")).status).toBe(200);
    expect(await seatOf(twice)).toBeNull();

    // The workspace was deleted before the refund: the seat is still freed.
    const deleted = await createOrg("deleted");
    const paid = await checkout(deleted, STARTER_MONTH.id);
    const paidPayment = await pay(paid);
    const seatNumber = (await seatOf(deleted))!.seat;
    await db.delete(organization).where(eq(organization.id, deleted));
    sim.refund(paidPayment, paid.amount);
    expect((await webhook(paidPayment, "payment_refunded")).status).toBe(200);
    expect(
      await db
        .select()
        .from(foundingSeat)
        .where(eq(foundingSeat.seat, seatNumber)),
    ).toHaveLength(0);

    // A refund that frees the seat cancels its open founding renewal, so
    // it cannot be paid at 50% off any more.
    const renewing = await createOrg("renewing");
    const checkoutAttempt = await checkout(renewing, STARTER_MONTH.id);
    const checkoutPayment = await pay(checkoutAttempt);
    const period = await periodOf(renewing);
    await renewMoyasarSubscriptions({
      returnUrl: `${ORIGIN}/billing`,
      referenceIds: [renewing],
      now: () => new Date(period.periodEndsAt.getTime() - DAY_MS),
    });
    const renewal = await renewalOf(period.id);
    expect(renewal.founding).toBe(true);
    sim.refund(checkoutPayment, checkoutAttempt.amount);
    expect((await webhook(checkoutPayment, "payment_refunded")).status).toBe(
      200,
    );
    expect(await seatOf(renewing)).toBeNull();
    expect(sim.invoices.get(renewal.providerInvoiceId!)?.status).toBe(
      "canceled",
    );
  });

  it("the database bound on seats is FOUNDING_OFFER.stores", async () => {
    const [row] = await db.execute<{ def: string }>(
      sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'founding_seat_number'`,
    );
    const bound = /seat >= 1\) AND \(seat <= (\d+)\)/i.exec(row!.def);
    expect(Number(bound?.[1])).toBe(FOUNDING_OFFER.stores);
  });
  it("the 50th and 51st stores racing: exactly one gets the last seat", async () => {
    await fillSeats(1);
    expect(await seatCount()).toBe(FOUNDING_OFFER.stores - 1);
    const racers = await Promise.all(
      ["r1", "r2", "r3", "r4"].map((label) => createOrg(label)),
    );

    const attempts = await Promise.all(
      racers.map((org) => checkout(org, STARTER_MONTH.id)),
    );
    const winners = attempts.filter((attempt) => attempt.founding);
    expect(winners).toHaveLength(1);
    expect(winners[0]!.amount).toBe(foundingCharge(STARTER_MONTH));
    for (const loser of attempts.filter((attempt) => !attempt.founding)) {
      expect(loser.amount).toBe(listCharge(STARTER_MONTH));
    }
    expect(await seatCount()).toBe(FOUNDING_OFFER.stores);

    // The 51st store, now: list price, no seat.
    const late = await createOrg("51st");
    expect(await checkout(late, STARTER_MONTH.id)).toMatchObject({
      founding: false,
      amount: listCharge(STARTER_MONTH),
    });
    expect(await seatOf(late)).toBeNull();

    // The database refuses a 51st seat even past the code's check.
    await expect(
      db.insert(foundingSeat).values({ seat: 51, planId: "starter" }),
    ).rejects.toMatchObject({
      cause: expect.objectContaining({
        constraint_name: "founding_seat_number",
      }),
    });
    // And a workspace cannot hold two seats.
    const [winner] = await db
      .select()
      .from(foundingSeat)
      .where(eq(foundingSeat.workspaceId, winners[0]!.referenceId));
    await db.delete(foundingSeat).where(eq(foundingSeat.seat, 1));
    await expect(
      db.insert(foundingSeat).values({
        seat: 1,
        workspaceId: winner!.workspaceId,
        planId: "starter",
      }),
    ).rejects.toMatchObject({
      cause: expect.objectContaining({
        constraint_name: "founding_seat_workspaceId_unique",
      }),
    });
  });
});

describe("Founding-50 seat after a Stripe refund (#984)", () => {
  beforeEach(async () => {
    await db.delete(foundingSeat);
  });

  /** A store whose Stripe checkout started its seat, and two paid months. */
  const seated = async (label: string) => {
    const org = await createOrg(label);
    const sub = `sub_${label}_${RUN_ID}`;
    const now = new Date();
    expect(
      await stripeFounding.reserveStripeFounding(
        org,
        "starter-month-usd",
        "month",
      ),
    ).not.toBeNull();
    await db
      .update(foundingSeat)
      .set({
        attemptId: `cs_${sub}`,
        startsAt: now,
        endsAt: new Date(now.getTime() + 1000),
      })
      .where(eq(foundingSeat.workspaceId, org));
    stripeStub.refunds.clear();
    stripeStub.subscriptions = [];
    stripeStub.invoices = [
      { id: "in_2", total: 4950, amount_paid: 4950 },
      { id: "in_1", total: 4950, amount_paid: 4950 },
    ];
    const release = (status: string, metadata: object = { founding: "x" }) =>
      stripeFounding.releaseRefundedStripeSeat({
        id: sub,
        customer: "cus",
        status,
        metadata,
      });
    return { org, sub, release };
  };
  const refundAll = () => {
    for (const { id, amount_paid } of stripeStub.invoices) {
      stripeStub.refunds.set(id, amount_paid);
    }
  };

  it("frees the seat once cancelled and fully refunded; the store gets the offer again", async () => {
    const { org, release } = await seated("st-free");
    const other = await seated("st-other");
    refundAll();
    await release("canceled");
    expect(await seatOf(org)).toBeNull();
    expect(await seatOf(other.org)).not.toBeNull();
    await release("canceled"); // redelivered
    expect(
      await stripeFounding.reserveStripeFounding(
        org,
        "starter-month-usd",
        "month",
      ),
    ).toMatchObject({ planId: "starter" });
    // A late event of the old subscription leaves the new reservation alone.
    await release("canceled");
    expect(await seatOf(org)).not.toBeNull();
  });

  it("keeps the seat while the subscription can still renew", async () => {
    const { org, release } = await seated("st-live");
    refundAll();
    await release("active"); // also `cancel_at_period_end`: can be undone
    await release("past_due");
    expect(await seatOf(org)).not.toBeNull();
  });

  it("keeps the seat when any payment was kept, or was made from credit", async () => {
    const { org, release } = await seated("st-kept");
    stripeStub.refunds.set("in_2", 4950);
    await release("canceled");
    stripeStub.refunds.set("in_1", 4949);
    await release("canceled");
    refundAll();
    stripeStub.invoices[1]!.amount_paid = 0;
    await release("canceled");
    stripeStub.invoices[1]!.amount_paid = 3000; // the rest was credit
    stripeStub.refunds.set("in_1", 3000);
    await release("canceled");
    expect(await seatOf(org)).not.toBeNull();
  });

  it("a store that paid twice keeps its seat for the subscription it kept", async () => {
    const { org, sub, release } = await seated("st-twice");
    refundAll();
    const metadata = { founding: "x" };
    const kept = { id: `${sub}_b`, status: "active", metadata };
    stripeStub.subscriptions = [
      { id: sub, status: "canceled", metadata },
      kept,
    ];
    await release("canceled");
    expect(await seatOf(org)).toMatchObject({ attemptId: `cs_${kept.id}` });
    // The kept one is refunded and cancelled too: now the seat is free.
    kept.status = "canceled";
    await stripeFounding.releaseRefundedStripeSeat({
      ...kept,
      customer: "cus",
    });
    expect(await seatOf(org)).toBeNull();
  });

  it("another subscription that never held the offer does not keep the seat", async () => {
    const { org, sub, release } = await seated("st-others");
    refundAll();
    stripeStub.subscriptions = [
      { id: `${sub}_list`, status: "active", metadata: {} },
      {
        id: `${sub}_unpaid`,
        status: "incomplete_expired",
        metadata: { founding: "x" },
      },
    ];
    await release("canceled");
    expect(await seatOf(org)).toBeNull();
  });

  it("a list-price subscription frees nothing", async () => {
    const { org, release } = await seated("st-list");
    refundAll();
    await release("canceled", {});
    expect(await seatOf(org)).not.toBeNull();
  });
});
