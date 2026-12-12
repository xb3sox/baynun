import { describe, expect, it } from "vitest";

import orderCreated from "./fixtures/order-created.json";
import orderShipped from "./fixtures/order-shipment-created.json";
import {
  parseSallaOrderEvent,
  sallaOrderEventKey,
  sallaOrderPhone,
  sallaOrderValues,
} from "./order-events";

import type { SallaOrder } from "./order-events";

const parsed = (payload: unknown) => {
  const event = parseSallaOrderEvent(payload);
  if (!event) throw new Error("not an order event");
  return event;
};

const withCustomer = (customer: Record<string, unknown> | null): SallaOrder =>
  parsed({
    ...orderCreated,
    data: { ...orderCreated.data, customer },
  }).order;

describe("parseSallaOrderEvent", () => {
  it("reads order.created and order.shipment.created, nothing else", () => {
    expect(parsed(orderCreated)).toMatchObject({
      event: "order.created",
      merchantId: "1305146709",
      order: { id: "1820000001" },
    });
    expect(parsed(orderShipped).event).toBe("order.shipment.created");
    expect(
      parseSallaOrderEvent({ ...orderCreated, event: "order.updated" }),
    ).toBeNull();
    expect(
      parseSallaOrderEvent({ ...orderCreated, event: "abandoned.cart" }),
    ).toBeNull();
    expect(
      parseSallaOrderEvent({ event: "order.created", merchant: 1, data: {} }),
    ).toBeNull();
    expect(parseSallaOrderEvent(null)).toBeNull();
  });

  it("keys a new order by store and order, a shipment by its own id too", () => {
    expect(sallaOrderEventKey(parsed(orderCreated))).toBe(
      "salla:1305146709:order.created:1820000001",
    );
    expect(sallaOrderEventKey(parsed(orderShipped))).toBe(
      "salla:1305146709:order.shipment.created:1820000001:362985662",
    );
  });

  it("reads a numeric mobile_code", () => {
    const event = parsed({
      ...orderCreated,
      data: {
        ...orderCreated.data,
        customer: { mobile: 555555555, mobile_code: 966 },
      },
    });
    expect(event.order.customer?.mobile_code).toBe("966");
    expect(sallaOrderPhone(event.order)).toBe("+966555555555");
  });
});

describe("sallaOrderPhone", () => {
  it("joins Salla's national number and calling code as E.164", () => {
    expect(sallaOrderPhone(parsed(orderCreated).order)).toBe("+966555555555");
    expect(
      sallaOrderPhone(
        withCustomer({ mobile: "0555555555", mobile_code: "966" }),
      ),
    ).toBe("+966555555555");
    expect(sallaOrderPhone(withCustomer({ mobile: "+971 50 123 4567" }))).toBe(
      "+971501234567",
    );
    expect(sallaOrderPhone(withCustomer({ mobile: "٠٠٩٦٦٥٥٥٥٥٥٥٥٥" }))).toBe(
      "+966555555555",
    );
  });

  it("never guesses a country, and needs a number", () => {
    expect(sallaOrderPhone(withCustomer({ mobile: "0555555555" }))).toBeNull();
    expect(
      sallaOrderPhone(withCustomer({ mobile: null, mobile_code: "+966" })),
    ).toBeNull();
    expect(sallaOrderPhone(withCustomer(null))).toBeNull();
  });
});

describe("sallaOrderValues", () => {
  it("fills a new order's values", () => {
    expect(sallaOrderValues(parsed(orderCreated).order, "Contact")).toEqual({
      customer_name: "Sara",
      order_number: "#21000001",
      order_total: "230.50 SAR",
      order_status_url: "https://ward.example/order/1820000001",
      tracking_number: null,
      tracking_url: null,
    });
  });

  it("fills a shipped order's tracking from its latest shipment", () => {
    expect(sallaOrderValues(parsed(orderShipped).order, null)).toMatchObject({
      tracking_number: "SMSA846984645",
      tracking_url: "https://track.example.com/SMSA846984645",
    });
  });

  /** The shipped fixture with Salla's current shipment and its list. */
  const shippedWith = (
    current: Record<string, unknown>,
    shipments: Record<string, unknown>[],
  ) =>
    parsed({
      ...orderShipped,
      data: {
        ...orderShipped.data,
        shipping: { ...orderShipped.data.shipping, shipment: current },
        shipments,
      },
    });

  it("takes the number and link of the shipment just created, from one record", () => {
    // The created shipment is the first one listed, not the last.
    const event = shippedWith({ id: 2 }, [
      {
        id: 2,
        tracking_number: "NEW-2",
        tracking_link: "https://track.example.com/NEW-2",
      },
      {
        id: 1,
        tracking_number: "OLD-1",
        tracking_link: "https://track.example.com/OLD-1",
      },
    ]);
    expect(sallaOrderValues(event.order, null)).toMatchObject({
      tracking_number: "NEW-2",
      tracking_url: "https://track.example.com/NEW-2",
    });
    expect(sallaOrderEventKey(event)).toMatch(/:1820000001:2$/);

    // Never one shipment's number with another's link.
    const noLink = shippedWith({ id: 2 }, [
      { id: 2, tracking_number: "NEW-2", tracking_link: null },
      { id: 1, tracking_link: "https://track.example.com/OLD-1" },
    ]);
    expect(sallaOrderValues(noLink.order, null)).toMatchObject({
      tracking_number: "NEW-2",
      tracking_url: null,
    });
  });

  it("an http link does not hide the same shipment's https one", () => {
    const event = shippedWith(
      { id: 7, tracking_link: "https://track.example.com/S7" },
      [
        {
          id: 7,
          tracking_number: "S7",
          tracking_link: "http://track.example.com/S7",
        },
      ],
    );
    expect(sallaOrderValues(event.order, null)).toMatchObject({
      tracking_number: "S7",
      tracking_url: "https://track.example.com/S7",
    });
  });

  it("falls back to the contact's name, and drops what is not usable", () => {
    const order = parsed({
      ...orderCreated,
      data: {
        ...orderCreated.data,
        reference_id: null,
        urls: { customer: "http://insecure.example/o/1" },
        amounts: { total: { amount: 12.345, currency: "KWD" } },
        customer: { first_name: " ", mobile: 1 },
        shipping: { shipment: { tracking_link: "javascript:alert(1)" } },
      },
    }).order;
    expect(sallaOrderValues(order, "Huda")).toMatchObject({
      customer_name: "Huda",
      order_number: "#1820000001",
      order_total: "12.345 KWD",
      order_status_url: null,
      tracking_url: null,
    });
  });
});
