import { describe, expect, it } from "vitest";

import orderCreate from "./fixtures/order-create.json";
import orderStatusUpdate from "./fixtures/order-status-update.json";
import {
  parseZidOrderEvent,
  zidOrderEventKey,
  zidOrderPhone,
  zidOrderValues,
} from "./order-events";

import type { ZidOrder } from "./order-events";

const parsed = (event: string, payload: unknown, store = "251073") => {
  const orderEvent = parseZidOrderEvent(event, store, payload);
  if (!orderEvent) throw new Error("not an order event");
  return orderEvent;
};

const withCustomer = (customer: Record<string, unknown> | null): ZidOrder =>
  parsed("order.create", { ...orderCreate, customer }).order;

describe("parseZidOrderEvent", () => {
  it("reads a new order and an order put in delivery, nothing else", () => {
    expect(parsed("order.create", orderCreate)).toMatchObject({
      event: "order.create",
      whatsAppEvent: "order_created",
      storeId: "251073",
      order: { id: "25304285" },
    });
    expect(parsed("order.status.update", orderStatusUpdate)).toMatchObject({
      event: "order.status.update",
      whatsAppEvent: "order_fulfilled",
    });
    // Zid's enum spells it both ways.
    expect(
      parsed("order.status.update", {
        ...orderStatusUpdate,
        order_status: { name: "Shipping", code: "inDelivery" },
      }).whatsAppEvent,
    ).toBe("order_fulfilled");
    // Any other status change is not a shipped order.
    for (const code of [
      "new",
      "preparing",
      "ready",
      "delivered",
      "cancelled",
    ]) {
      expect(
        parseZidOrderEvent("order.status.update", "251073", {
          ...orderStatusUpdate,
          order_status: { name: code, code },
        }),
      ).toBeNull();
    }
    expect(
      parseZidOrderEvent("order.update", "251073", orderCreate),
    ).toBeNull();
    expect(
      parseZidOrderEvent("product.update", "251073", orderCreate),
    ).toBeNull();
    expect(parseZidOrderEvent("order.create", "251073", {})).toBeNull();
    expect(parseZidOrderEvent("order.create", "251073", null)).toBeNull();
  });

  it("refuses an order of another store than the one on the URL", () => {
    expect(parseZidOrderEvent("order.create", "999", orderCreate)).toBeNull();
    // A body without its store id is the URL's store.
    const { store_id: _storeId, ...bare } = orderCreate;
    expect(parsed("order.create", bare, "999").storeId).toBe("999");
  });

  it("keys an event by store, event and order", () => {
    expect(zidOrderEventKey(parsed("order.create", orderCreate))).toBe(
      "zid:251073:order.create:25304285",
    );
    expect(
      zidOrderEventKey(parsed("order.status.update", orderStatusUpdate)),
    ).toBe("zid:251073:order.status.update:25304285");
  });
});

describe("zidOrderPhone", () => {
  it("reads Zid's international mobile as E.164", () => {
    expect(zidOrderPhone(parsed("order.create", orderCreate).order)).toBe(
      "+966555555555",
    );
    expect(zidOrderPhone(withCustomer({ mobile: "966555555555" }))).toBe(
      "+966555555555",
    );
    expect(zidOrderPhone(withCustomer({ mobile: "00971 50 123 4567" }))).toBe(
      "+971501234567",
    );
    expect(zidOrderPhone(withCustomer({ mobile: "٠٠٩٦٦٥٥٥٥٥٥٥٥٥" }))).toBe(
      "+966555555555",
    );
  });

  it("never guesses a country, and needs a number", () => {
    expect(zidOrderPhone(withCustomer({ mobile: "0555555555" }))).toBeNull();
    expect(zidOrderPhone(withCustomer({ mobile: "555555555" }))).toBeNull();
    expect(zidOrderPhone(withCustomer({ mobile: null }))).toBeNull();
    expect(zidOrderPhone(withCustomer(null))).toBeNull();
  });
});

describe("zidOrderValues", () => {
  it("fills a new order's values", () => {
    expect(
      zidOrderValues(parsed("order.create", orderCreate).order, "Contact"),
    ).toEqual({
      customer_name: "Sara",
      order_number: "#25304285",
      order_total: "230.50 SAR",
      order_status_url: "https://ward.zid.store/o/8OVNEhyqcf/inv",
      tracking_number: null,
      tracking_url: null,
    });
  });

  it("fills a shipped order's tracking", () => {
    expect(
      zidOrderValues(
        parsed("order.status.update", orderStatusUpdate).order,
        null,
      ),
    ).toMatchObject({
      tracking_number: "ARX846984645",
      tracking_url: "https://track.example.com/ARX846984645",
    });
  });

  it("falls back to the contact's name, and drops what is unusable", () => {
    const order = parsed("order.create", {
      ...orderCreate,
      customer: { mobile: "+966555555555" },
      order_url: "http://ward.zid.store/o/x",
      order_total: "abc",
    }).order;
    expect(zidOrderValues(order, "Contact")).toMatchObject({
      customer_name: "Contact",
      order_total: null,
      order_status_url: null,
    });
  });
});
