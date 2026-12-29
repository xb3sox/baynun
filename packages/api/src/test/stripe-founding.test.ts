/**
 * Issue #942: Stripe checkout applies the Founding-50 offer like Moyasar
 * (#689): the same seat reservation decides eligibility, and an eligible
 * checkout carries the 50%-off, 24-month coupon. The Stripe SDK, the
 * database and the seat module are stubbed (no network, no paid API).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  sessions,
  reserve,
  seatUpdates,
  updateResults,
  ownSeat,
  takeSeat,
  deletedDiscounts,
  trueUps,
  invoiceMetadata,
  refunded,
} = vi.hoisted(() => ({
  sessions: [] as Record<string, unknown>[],
  reserve: vi.fn<
    (...args: unknown[]) => Promise<{
      isFounding: boolean;
      payableUntil: Date | null;
    }>
  >(),
  seatUpdates: [] as Record<string, unknown>[],
  // Rows each seat `update ... returning` finds, in call order (default 1).
  updateResults: [] as number[],
  ownSeat:
    vi.fn<
      () => Promise<{ seat: number; startsAt?: Date; endsAt?: Date } | null>
    >(),
  takeSeat:
    vi.fn<() => Promise<{ seat: number; startsAt?: Date | null } | null>>(),
  deletedDiscounts: [] as string[],
  trueUps: [] as Record<string, unknown>[],
  // Metadata Stripe holds per invoice (what `invoices.retrieve` returns).
  invoiceMetadata: new Map<string, Record<string, string>>(),
  // Subscriptions cancelled in Stripe, their one invoice refunded.
  refunded: new Set<string>(),
}));

vi.mock("../../../billing/web/src/providers/stripe/sdk", () => {
  const fake = {
    prices: {
      list: ({ lookup_keys }: { lookup_keys: string[] }) =>
        Promise.resolve({ data: [{ id: `price_${lookup_keys[0]}` }] }),
    },
    customers: {
      create: () => Promise.resolve({ id: "cus_test_1" }),
      retrieve: () => Promise.resolve({ id: "cus_test_1" }),
    },
    checkout: {
      sessions: {
        create: (params: Record<string, unknown>) => {
          sessions.push(params);
          return Promise.resolve({ id: "cs_test_1", url: "https://x.test" });
        },
        list: () =>
          Object.assign(Promise.resolve({ data: [] }), {
            [Symbol.asyncIterator]: () => [].values(),
          }),
        expire: () => Promise.resolve(null),
      },
    },
    subscriptions: {
      retrieve: (id: string) =>
        Promise.resolve({
          id,
          status: refunded.has(id) ? "canceled" : "active",
          default_payment_method: "pm_sub",
          items: {
            data: [
              {
                price: { metadata: { variant_id: "starter-month-usd" } },
                current_period_start: 1_800_000_000,
                current_period_end: 1_802_592_000,
              },
            ],
          },
        }),
      deleteDiscount: (id: string) => {
        deletedDiscounts.push(id);
        return Promise.resolve({ deleted: true });
      },
    },
    invoices: {
      list: async function* () {
        yield await Promise.resolve({ id: "in_1", total: 1, amount_paid: 1 });
      },
      create: (params: Record<string, unknown>) => {
        trueUps.push({ invoice: params });
        return Promise.resolve({ id: "in_true_up" });
      },
      retrieve: (id: string) =>
        Promise.resolve({ id, metadata: invoiceMetadata.get(id) ?? {} }),
      update: (
        id: string,
        { metadata }: { metadata: Record<string, string> },
      ) => {
        invoiceMetadata.set(id, { ...invoiceMetadata.get(id), ...metadata });
        return Promise.resolve({ id, metadata: invoiceMetadata.get(id) });
      },
      finalizeInvoice: (id: string) => {
        trueUps.push({ finalized: id });
        return Promise.resolve({ id });
      },
    },
    invoiceItems: {
      create: (params: Record<string, unknown>) => {
        trueUps.push({ item: params });
        return Promise.resolve({ id: "ii_true_up" });
      },
    },
    promotionCodes: {
      list: () => Promise.resolve({ data: [{ id: "promo_test_1" }] }),
    },
  };
  return { stripe: () => fake };
});

vi.mock("@workspace/billing/server", () => ({
  getCustomersByReferenceId: () => Promise.resolve([]),
  upsertCustomer: () =>
    Promise.resolve([{ id: "c1", referenceId: "org_1", externalId: "cus" }]),
  updateCustomer: () => Promise.resolve(),
  getCustomerByExternalId: () =>
    Promise.resolve({ id: "c1", referenceId: "org_1", externalId: "cus" }),
  getSubscriptionsByCustomerId: () => Promise.resolve([]),
  getOrganizationBillableSeatsCount: () => Promise.resolve(1),
  upsertOrder: () => Promise.resolve(),
  upsertSubscription: () => Promise.resolve([{ id: "sub_row" }]),
}));

// No refund here (#980 has its own suite, on the real database).
vi.mock("../../../billing/web/src/providers/stripe/refund-state", () => ({
  lockCustomer: () => Promise.resolve([]),
  findStoredRow: () => Promise.resolve(undefined),
  hasRefunds: () => Promise.resolve(false),
  hasSameLinks: () => Promise.resolve(true),
  linkEndingRefunds: () => Promise.resolve(),
  isEndedByRefund: () => Promise.resolve(false),
  sumRefunds: () => Promise.resolve({ total: 1, refundedAt: 1 }),
}));

vi.mock("@workspace/db/server", () => {
  const tx = {
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: () => ({
          returning: () => {
            seatUpdates.push(values);
            const rows = updateResults.shift() ?? 1;
            return Promise.resolve(rows ? [{ seat: 1 }] : []);
          },
        }),
      }),
    }),
  };
  return {
    db: {
      ...tx,
      transaction: (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  };
});

vi.mock(
  "../../../billing/web/src/providers/moyasar/founding",
  async (orig) => ({
    ...(await orig<object>()),
    reserveFoundingCheckout: reserve,
    foundingSeatOf: ownSeat,
    takeSeat,
    // The database is a stub here; founding-grant.test.ts covers it.
    fillSeatIdentity: () => Promise.resolve(),
  }),
);

// Typed locally: a type import would pull billing-web's sources into this
// package's program (as in stripe-billing.test.ts).
interface StripeCheckout {
  checkout: (payload: {
    user: { id: string; email: string };
    referenceId: string;
    variant: { id: string };
    discount?: { code: string };
    redirect: { success: string; cancel: string };
  }) => Promise<{ url: string | null }>;
  checkoutStatusChangeHandler: (session: object) => Promise<void>;
}
const { checkout, checkoutStatusChangeHandler } =
  await vi.importActual<StripeCheckout>(
    "../../../billing/web/src/providers/stripe/checkout",
  );
const { trueUpFoundingInvoice } = await vi.importActual<{
  trueUpFoundingInvoice: (invoice: object) => Promise<number>;
}>("../../../billing/web/src/providers/stripe/founding");
const { foundingCouponId } = await vi.importActual<{
  foundingCouponId: (planId: string) => string;
}>("../../../billing/web/src/providers/stripe/founding");

const NOW = new Date("2026-12-20T12:00:00Z");
const HOUR = 60 * 60 * 1000;

const buy = (variant: string, code?: string) =>
  checkout({
    user: { id: "u1", email: "owner@example.com" },
    referenceId: "org_1",
    variant: { id: variant },
    ...(code ? { discount: { code } } : {}),
    redirect: { success: "https://s.test", cancel: "https://c.test" },
  });

/** A Stripe timestamp (seconds) for an ISO date. */
const at = (iso: string) => new Date(iso).getTime() / 1000;

const lastSession = () => sessions.at(-1)!;

describe("Founding-50 at Stripe checkout (#942)", () => {
  beforeEach(() => {
    sessions.length = 0;
    seatUpdates.length = 0;
    reserve.mockReset();
    updateResults.length = 0;
    deletedDiscounts.length = 0;
    trueUps.length = 0;
    invoiceMetadata.clear();
    refunded.clear();
    ownSeat.mockReset().mockResolvedValue(null);
    takeSeat.mockReset().mockResolvedValue(null);
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  });

  it("eligible: reserves a seat and applies the 50% / 24-month coupon", async () => {
    reserve.mockResolvedValue({
      isFounding: true,
      payableUntil: new Date(NOW.getTime() + 20 * HOUR),
    });

    await buy("starter-month-usd", "SOMECODE");

    expect(reserve).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      "starter-month-usd",
      expect.objectContaining({
        now: NOW,
        periodEndsAt: new Date("2027-01-20T12:00:00Z"),
        invoiceTtlMs: 24 * HOUR,
      }),
    );
    const session = lastSession();
    // The founding coupon replaces any typed code: one discount, as on SAR.
    expect(session.discounts).toEqual([{ coupon: "founding-50-starter" }]);
    // One coupon per plan: Stripe only discounts the plan the seat is on.
    expect(foundingCouponId("growth")).toBe("founding-50-growth");
    // The checkout is payable only while its reservation holds the seat.
    expect(session.expires_at).toBe((NOW.getTime() + 20 * HOUR) / 1000);
    expect(session.metadata).toEqual({ founding: "starter-month-usd" });
    // The subscription carries it too, so its invoices can be trued up.
    expect(session.subscription_data).toEqual({
      metadata: { founding: "starter-month-usd" },
    });
  });

  it("prices a yearly checkout's period as a year", async () => {
    reserve.mockResolvedValue({ isFounding: false, payableUntil: null });
    await buy("starter-year-usd");
    expect(reserve).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      "starter-year-usd",
      expect.objectContaining({
        periodEndsAt: new Date("2027-12-20T12:00:00Z"),
      }),
    );
  });

  it("not eligible (no proven store): list price, typed code kept", async () => {
    reserve.mockResolvedValue({ isFounding: false, payableUntil: null });
    await buy("starter-month-usd", "SOMECODE");
    const session = lastSession();
    expect(session.discounts).toEqual([{ promotion_code: "promo_test_1" }]);
    expect(session.expires_at).toBeUndefined();
    expect(session.metadata).toBeUndefined();
  });

  it("offer full (every seat taken): list price, no coupon", async () => {
    reserve.mockResolvedValue({ isFounding: false, payableUntil: null });
    await buy("starter-month-usd");
    expect(lastSession().discounts).toBeUndefined();
  });

  it("a seat already started elsewhere gets no fresh 24-month coupon", async () => {
    // Its window started earlier; a new 24-month coupon would outlast it.
    reserve.mockResolvedValue({ isFounding: true, payableUntil: null });
    await buy("starter-month-usd");
    expect(lastSession().discounts).toBeUndefined();
  });

  it("keeps a short reservation payable for Stripe's 30-minute minimum", async () => {
    reserve.mockResolvedValue({
      isFounding: true,
      payableUntil: new Date(NOW.getTime() + 16 * 60 * 1000),
    });
    await buy("starter-month-usd");
    expect(lastSession().expires_at).toBe(
      Math.ceil((NOW.getTime() + 31 * 60 * 1000) / 1000),
    );
  });

  it("starts the reserved seat when the founding checkout is paid", async () => {
    await checkoutStatusChangeHandler({
      id: "cs_test_1",
      mode: "subscription",
      customer: "cus",
      subscription: "sub_test_1",
      payment_status: "paid",
      created: NOW.getTime() / 1000,
      metadata: { founding: "starter-month-usd" },
    });

    expect(seatUpdates).toEqual([
      {
        planId: "starter",
        attemptId: "cs_test_1",
        startsAt: NOW,
        endsAt: new Date("2028-12-20T12:00:00Z"),
      },
    ]);
  });

  it("starts no seat for a list-price or unpaid checkout", async () => {
    const base = {
      id: "cs_test_2",
      mode: "subscription",
      customer: "cus",
      subscription: "sub_test_2",
    };
    for (const session of [
      { ...base, payment_status: "paid", metadata: {} },
      {
        ...base,
        payment_status: "unpaid",
        metadata: { founding: "starter-month-usd" },
      },
    ]) {
      await checkoutStatusChangeHandler(session);
    }
    expect(seatUpdates).toEqual([]);
  });

  const paid = {
    id: "cs_test_3",
    mode: "subscription",
    customer: "cus",
    subscription: "sub_test_3",
    payment_status: "paid",
    metadata: { founding: "starter-month-usd" },
  };

  it("late payment: a released reservation takes a free seat again", async () => {
    updateResults.push(0, 1); // released, then started on the new seat
    takeSeat.mockResolvedValue({ seat: 7 });
    await checkoutStatusChangeHandler(paid);
    expect(takeSeat).toHaveBeenCalledOnce();
    expect(seatUpdates).toHaveLength(2);
    expect(deletedDiscounts).toEqual([]);
  });

  it("late payment with no seat left: removes the coupon (list-price renewals)", async () => {
    updateResults.push(0);
    await checkoutStatusChangeHandler(paid);
    expect(deletedDiscounts).toEqual(["sub_test_3"]);
  });

  it("keeps the coupon when a concurrent delivery started the recovered seat", async () => {
    updateResults.push(0);
    takeSeat.mockResolvedValue({ seat: 7, startsAt: NOW });
    await checkoutStatusChangeHandler(paid);
    expect(seatUpdates).toHaveLength(1);
    expect(deletedDiscounts).toEqual([]);
  });

  it("a seat already started keeps its start and the coupon", async () => {
    updateResults.push(0);
    ownSeat.mockResolvedValue({ seat: 3 });
    await checkoutStatusChangeHandler(paid);
    expect(takeSeat).not.toHaveBeenCalled();
    expect(deletedDiscounts).toEqual([]);
  });

  it("a late checkout event of a refunded, cancelled subscription takes no seat (#984)", async () => {
    refunded.add(paid.subscription);
    takeSeat.mockResolvedValue({ seat: 7 });
    await checkoutStatusChangeHandler(paid);
    expect(seatUpdates).toEqual([]);
    expect(takeSeat).not.toHaveBeenCalled();
  });

  describe("true-up past the 24-month window", () => {
    const SEAT_ENDS = new Date("2028-12-20T00:00:00Z");
    const DAY = 24 * 60 * 60;
    const invoice = (
      start: string,
      end: string,
      metadata: Record<string, string> = { founding: "starter-year-usd" },
    ) => ({
      id: "in_year",
      customer: "cus",
      currency: "usd",
      parent: {
        subscription_details: { subscription: "sub_year", metadata },
      },
      lines: {
        data: [
          {
            period: { start: at(start), end: at(end) },
            discount_amounts: [{ amount: 19_500, discount: "di_1" }],
          },
        ],
      },
    });

    beforeEach(() => {
      ownSeat.mockResolvedValue({ seat: 1, startsAt: NOW, endsAt: SEAT_ENDS });
    });

    it("late monthly -> yearly switch: bills back the discount past month 24", async () => {
      // Switched one month before the window ends: 11 of 12 months are past it.
      const amount = await trueUpFoundingInvoice(
        invoice("2028-11-20T00:00:00Z", "2029-11-20T00:00:00Z"),
      );
      const share =
        (at("2029-11-20T00:00:00Z") - at("2028-12-20T00:00:00Z")) / (365 * DAY);
      expect(amount).toBe(Math.round(19_500 * share));
      expect(trueUps).toEqual([
        {
          invoice: expect.objectContaining({
            customer: "cus",
            // Collected with the card the subscription pays with.
            default_payment_method: "pm_sub",
          }),
        },
        {
          item: expect.objectContaining({
            invoice: "in_true_up",
            amount,
            currency: "usd",
          }),
        },
        { finalized: "in_true_up" },
      ]);
      // Later invoices are at list price.
      expect(deletedDiscounts).toEqual(["sub_year"]);
    });

    it("a redelivered invoice.paid bills nothing again, even past Stripe's idempotency window", async () => {
      const paid = invoice("2028-11-20T00:00:00Z", "2029-11-20T00:00:00Z");
      const amount = await trueUpFoundingInvoice(paid);
      expect(amount).toBeGreaterThan(0);
      trueUps.length = 0;
      // The redelivered event still carries the original discount amounts.
      expect(await trueUpFoundingInvoice(paid)).toBe(0);
      expect(trueUps).toEqual([]);
    });

    it("a yearly period inside the window keeps its discount", async () => {
      expect(
        await trueUpFoundingInvoice(
          invoice("2027-12-20T00:00:00Z", "2028-12-20T00:00:00Z"),
        ),
      ).toBe(0);
      expect(trueUps).toEqual([]);
      expect(deletedDiscounts).toEqual([]);
    });

    it("a period ending within the month-end margin stays founding", async () => {
      expect(
        await trueUpFoundingInvoice(
          invoice("2028-11-23T00:00:00Z", "2028-12-23T00:00:00Z"),
        ),
      ).toBe(0);
    });

    it("ignores invoices of non-founding subscriptions", async () => {
      expect(
        await trueUpFoundingInvoice(
          invoice("2028-11-20T00:00:00Z", "2029-11-20T00:00:00Z", {}),
        ),
      ).toBe(0);
      expect(ownSeat).not.toHaveBeenCalled();
    });
  });
});
