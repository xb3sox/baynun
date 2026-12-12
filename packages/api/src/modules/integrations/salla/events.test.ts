import { describe, expect, it } from "vitest";

import { canonicalPhone, parseSallaStoreEvent } from "./events";

const NOW = new Date("2026-12-01T10:00:00.000Z");

const ORDER_CREATED = {
  event: "order.created",
  merchant: 1305146709,
  created_at: "Tue Dec 01 2026 13:00:27 GMT+0300",
  data: {
    id: 1820000001,
    reference_id: 21000001,
    status: { id: 1, name: "بإنتظار المراجعة", slug: "under_review" },
    amounts: { total: { amount: 230.5, currency: "SAR" } },
    customer: {
      id: 9,
      first_name: "Sara",
      last_name: "Ali",
      mobile: 555555555,
      mobile_code: "+966",
      email: "Sara@Example.com",
      city: "Riyadh",
    },
    items: [
      { name: "Rose box", quantity: 2 },
      { name: "Card", quantity: 1 },
    ],
    shipping: { address: { street: "never stored" } },
  },
};

const CART_ABANDONED = {
  event: "abandoned.cart",
  merchant: 1305146709,
  created_at: "2026-12-01T09:30:00Z",
  data: {
    id: 77,
    total: { amount: 120, currency: "SAR" },
    checkout_url: "https://ward.example/checkout/abc",
    customer: {
      id: 3,
      name: "Omar",
      mobile: "+966 50 111 2222",
      email: null,
    },
    items: [{ product_id: 1, quantity: 3 }],
  },
};

describe("parseSallaStoreEvent", () => {
  it("summarises a new order without its address or raw payload", () => {
    const event = parseSallaStoreEvent(ORDER_CREATED, NOW);

    expect(event).toEqual({
      type: "order_created",
      merchantId: "1305146709",
      resourceId: "1820000001",
      reference: "21000001",
      status: "under_review",
      total: 230.5,
      currency: "SAR",
      itemCount: 3,
      customerName: "Sara Ali",
      customerPhone: "966555555555",
      customerEmail: "sara@example.com",
      checkoutUrl: null,
      occurredAt: new Date("2026-12-01T10:00:27.000Z"),
    });
    expect(JSON.stringify(event)).not.toContain("never stored");
  });

  it("summarises an abandoned cart, and its update, as the same cart", () => {
    const cart = parseSallaStoreEvent(CART_ABANDONED, NOW);
    const update = parseSallaStoreEvent(
      { ...CART_ABANDONED, event: "abandoned.cart.update" },
      NOW,
    );

    expect(cart).toMatchObject({
      type: "cart_abandoned",
      resourceId: "77",
      reference: null,
      total: 120,
      itemCount: 3,
      customerName: "Omar",
      customerPhone: "966501112222",
      customerEmail: null,
      checkoutUrl: "https://ward.example/checkout/abc",
      occurredAt: new Date("2026-12-01T09:30:00.000Z"),
    });
    expect(update).toMatchObject({ type: "cart_abandoned", resourceId: "77" });
  });

  it("counts items sold by weight as whole items (the column is an integer)", () => {
    const cart = parseSallaStoreEvent(
      {
        ...CART_ABANDONED,
        data: {
          ...CART_ABANDONED.data,
          items: [{ quantity: 1.5 }, { quantity: 0.25 }, { quantity: 1e12 }],
        },
      },
      NOW,
    );
    expect(cart?.itemCount).toBe(1_000_000);

    const order = parseSallaStoreEvent(
      {
        ...ORDER_CREATED,
        data: {
          ...ORDER_CREATED.data,
          items: [{ quantity: 1.5 }, { quantity: 0.25 }],
        },
      },
      NOW,
    );
    expect(order?.itemCount).toBe(2);
  });

  it("drops a total the column cannot hold (numeric 14,2)", () => {
    const withTotal = (amount: number) =>
      parseSallaStoreEvent(
        {
          ...ORDER_CREATED,
          data: {
            ...ORDER_CREATED.data,
            amounts: { total: { amount, currency: "SAR" } },
          },
        },
        NOW,
      )?.total;
    expect(withTotal(999_999_999_999.99)).toBe(999_999_999_999.99);
    expect(withTotal(-999_999_999_999.99)).toBe(-999_999_999_999.99);
    // These round to 1e12 in the column.
    expect(withTotal(999_999_999_999.995)).toBeNull();
    expect(withTotal(-999_999_999_999.996)).toBeNull();
    expect(withTotal(1e12)).toBeNull();
    // Kept as sent: Postgres rounds its decimal text (1.01, 0.15), where
    // floating-point cents would give 1.00 and 0.14.
    expect(withTotal(1.005)).toBe(1.005);
    expect(withTotal(0.145)).toBe(0.145);
    expect(withTotal(-1e15)).toBeNull();
  });

  it("keeps only an https checkout link", () => {
    const cart = parseSallaStoreEvent(
      {
        ...CART_ABANDONED,
        data: { ...CART_ABANDONED.data, checkout_url: "javascript:alert(1)" },
      },
      NOW,
    );
    expect(cart?.checkoutUrl).toBeNull();
  });

  it("falls back to the arrival time when Salla sends no readable time", () => {
    const event = parseSallaStoreEvent(
      { ...ORDER_CREATED, created_at: "not a date" },
      NOW,
    );
    expect(event?.occurredAt).toEqual(NOW);
  });

  it("ignores other events and malformed payloads", () => {
    expect(
      parseSallaStoreEvent({ ...ORDER_CREATED, event: "order.updated" }, NOW),
    ).toBeNull();
    expect(
      parseSallaStoreEvent({ event: "order.created", merchant: 1 }, NOW),
    ).toBeNull();
    expect(parseSallaStoreEvent(null, NOW)).toBeNull();
  });
});

describe("canonicalPhone", () => {
  it("writes one number one way: country code, then the national number without its trunk 0", () => {
    for (const written of [
      "+9660551234567",
      "0551234567",
      "+966551234567",
      "00966 55 123 4567",
      "966551234567",
      "9660551234567",
      "551234567",
      "٠٥٥١٢٣٤٥٦٧",
    ]) {
      expect(canonicalPhone(written)).toBe("966551234567");
    }
  });

  it("joins Salla's mobile code to a local mobile", () => {
    expect(canonicalPhone(555555555, "+966")).toBe("966555555555");
    expect(canonicalPhone("+966555555555", "+966")).toBe("966555555555");
    expect(canonicalPhone("0501234567", "+971")).toBe("971501234567");
    expect(canonicalPhone("+971 050 123 4567", "+966")).toBe("971501234567");
  });

  it("keeps numbers of different countries apart, even with the same ending", () => {
    expect(canonicalPhone("+66500000076")).toBe("66500000076");
    expect(canonicalPhone("+966500000076")).toBe("966500000076");
    expect(canonicalPhone("+971551234567")).not.toBe(
      canonicalPhone("0551234567"),
    );
  });

  it("is null without digits", () => {
    expect(canonicalPhone("", "+966")).toBeNull();
    expect(canonicalPhone(null, "+966")).toBeNull();
    expect(canonicalPhone("+", null)).toBeNull();
  });
});
