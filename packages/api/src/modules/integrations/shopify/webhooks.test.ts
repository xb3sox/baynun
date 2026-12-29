import { Hono } from "hono";
import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { internationalPhone } from "../../whatsapp/event-templates";
import ordersCreate from "./fixtures/orders-create.json";
import ordersFulfilled from "./fixtures/orders-fulfilled.json";
import {
  shopifyOrderRecipient,
  shopifyOrderSchema,
  shopifyOrderValues,
} from "./order-events";
import {
  SHOPIFY_ACCESS_TOKEN_SECRET,
  SHOPIFY_SHOP_DOMAIN_SECRET,
  createShopifyState,
  verifyShopifyWebhookHmac,
} from "./service";
import {
  createShopifyWebhookRouter,
  disconnectShopifyShop,
  handleShopifyCustomerRequest,
} from "./webhooks";

import type { DisconnectShopifyShopInput } from "./connection";
import type { ShopifyOrderDataStore, ShopifyOrderEvent } from "./order-events";
import type { ShopifyCredentialStore } from "./webhooks";

const SHOP = "demo-store.myshopify.com";
const OTHER_SHOP = "other-store.myshopify.com";
const SECRET = "webhook-signing-secret-for-tests-only";

function sign(body: string, secret = SECRET): string {
  return createHmac("sha256", secret).update(body, "utf8").digest("base64");
}

/**
 * Vault rows per workspace, as the router's store sees them: a shop's owner
 * is the one workspace whose vault names it (#577).
 */
function memoryStore(
  dispatch: (
    workspaceId: string,
    event: ShopifyOrderEvent,
  ) => Promise<unknown> = async () => {},
): {
  store: ShopifyCredentialStore;
  vault: Map<string, Map<string, string>>;
  removals: (DisconnectShopifyShopInput & { workspaceId: string })[];
} {
  const vault = new Map<string, Map<string, string>>([
    [
      "org_a",
      new Map([
        [SHOPIFY_ACCESS_TOKEN_SECRET, "shpat_a"],
        [SHOPIFY_SHOP_DOMAIN_SECRET, SHOP],
        ["MY_API_KEY", "owner-secret"],
      ]),
    ],
    [
      "org_b",
      new Map([
        [SHOPIFY_ACCESS_TOKEN_SECRET, "shpat_b"],
        [SHOPIFY_SHOP_DOMAIN_SECRET, OTHER_SHOP],
      ]),
    ],
  ]);
  const removals: (DisconnectShopifyShopInput & { workspaceId: string })[] = [];
  const ownerOf = (shop: string) =>
    [...vault.entries()].find(
      ([, secrets]) => secrets.get(SHOPIFY_SHOP_DOMAIN_SECRET) === shop,
    )?.[0] ?? null;
  return {
    vault,
    removals,
    store: {
      deliverOrderEvent: async (event) => {
        const workspaceId = ownerOf(event.shop);
        if (workspaceId) await dispatch(workspaceId, event);
        return workspaceId;
      },
      disconnectShop: async (input) => {
        const workspaceId = ownerOf(input.shop);
        if (!workspaceId) return { status: "not_connected" };
        const secrets = vault.get(workspaceId);
        for (const name of secrets?.keys() ?? []) {
          if (name.startsWith("integration:shopify:")) secrets?.delete(name);
        }
        removals.push({ workspaceId, ...input });
        return { status: "disconnected", workspaceId };
      },
    },
  };
}

type OrderDataCall = Parameters<ShopifyOrderDataStore["erase"]>[0] & {
  kind: "erase" | "report";
};

/** Records what the GDPR topics ask of the order data (#532). */
function memoryOrderData(): {
  orderData: ShopifyOrderDataStore;
  calls: OrderDataCall[];
} {
  const calls: OrderDataCall[] = [];
  return {
    calls,
    orderData: {
      erase: async (input) => {
        calls.push({ kind: "erase", ...input });
        return 1;
      },
      report: async (input) => {
        calls.push({ kind: "report", ...input });
        return 1;
      },
    },
  };
}

function buildApp(
  store: ShopifyCredentialStore,
  clientSecret: string | null = SECRET,
  orderData: ShopifyOrderDataStore = memoryOrderData().orderData,
) {
  return new Hono().route(
    "/webhooks",
    createShopifyWebhookRouter({
      getClientSecret: () => clientSecret ?? undefined,
      store,
      orderData,
    }),
  );
}

function post(
  app: Hono,
  topic: string,
  body: string,
  hmac: string | null = sign(body),
  headers: Record<string, string> = {},
) {
  return app.request("/webhooks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-shopify-topic": topic,
      "x-shopify-shop-domain": SHOP,
      ...(hmac === null ? {} : { "x-shopify-hmac-sha256": hmac }),
      ...headers,
    },
    body,
  });
}

describe("Shopify webhook HMAC", () => {
  const body = JSON.stringify({ shop_domain: SHOP });

  it("accepts the base64 HMAC-SHA256 of the raw body", () => {
    expect(
      verifyShopifyWebhookHmac(Buffer.from(body), sign(body), SECRET),
    ).toBe(true);
  });

  it("rejects a missing, malformed, wrong-key or wrong-body signature", () => {
    const raw = Buffer.from(body);
    expect(verifyShopifyWebhookHmac(raw, undefined, SECRET)).toBe(false);
    expect(verifyShopifyWebhookHmac(raw, "", SECRET)).toBe(false);
    expect(verifyShopifyWebhookHmac(raw, "not base64!", SECRET)).toBe(false);
    expect(verifyShopifyWebhookHmac(raw, sign(body, "other"), SECRET)).toBe(
      false,
    );
    expect(
      verifyShopifyWebhookHmac(Buffer.from(`${body} `), sign(body), SECRET),
    ).toBe(false);
  });
});

describe("Shopify mandatory webhooks", () => {
  it("returns 401 and changes nothing on a bad HMAC", async () => {
    const { store, vault, removals } = memoryStore();
    const app = buildApp(store);
    const body = JSON.stringify({ id: 1 });

    for (const hmac of [null, sign(body, "wrong-secret"), "garbage"]) {
      const response = await post(app, "app/uninstalled", body, hmac);
      expect(response.status).toBe(401);
    }
    expect(removals).toEqual([]);
    expect(vault.get("org_a")?.get(SHOPIFY_ACCESS_TOKEN_SECRET)).toBe(
      "shpat_a",
    );
  });

  it("returns 401 when the app secret is not configured", async () => {
    const { store } = memoryStore();
    const body = JSON.stringify({ id: 1 });
    const response = await post(buildApp(store, null), "app/uninstalled", body);
    expect(response.status).toBe(401);
  });

  it("accepts no other value signed with the client secret as a webhook", async () => {
    const { store } = memoryStore();
    const disconnect = vi.spyOn(store, "disconnectShop");
    const app = buildApp(store);
    const state = createShopifyState(
      { workspaceId: "org_x", userId: "user_x", shop: "other.myshopify.com" },
      SECRET,
    );
    const [payload = "", signature = ""] = state.split(".");
    const callback = "code=abc&shop=other.myshopify.com&timestamp=1";
    const pairs = [
      [payload, Buffer.from(signature, "base64url").toString("base64")],
      [payload, sign(payload)],
      [callback, sign(callback)],
      ["[]", sign("[]")],
    ] as const;
    for (const topic of ["app/uninstalled", "shop/redact"]) {
      for (const [body, hmac] of pairs) {
        expect((await post(app, topic, body, hmac)).status).toBe(401);
      }
    }
    expect(disconnect).not.toHaveBeenCalled();
  });

  it.each([{ id: 1, domain: null, myshopify_domain: null }, { id: 1 }])(
    "takes the header's shop when the signed body names none: %j",
    async (payload) => {
      const { store } = memoryStore();
      const disconnect = vi.spyOn(store, "disconnectShop");
      const body = JSON.stringify(payload);
      const response = await post(buildApp(store), "app/uninstalled", body);
      expect(response.status).toBe(200);
      expect(disconnect).toHaveBeenCalledWith(
        expect.objectContaining({ shop: SHOP }),
      );
    },
  );

  it("refuses a webhook whose signed body names another shop", async () => {
    const { store } = memoryStore();
    const disconnect = vi.spyOn(store, "disconnectShop");
    const app = buildApp(store);
    for (const topic of ["app/uninstalled", "shop/redact"]) {
      for (const named of [
        { shop_domain: "other.myshopify.com" },
        { myshopify_domain: "other.myshopify.com" },
      ]) {
        const other = JSON.stringify(named);
        expect((await post(app, topic, other)).status).toBe(401);
      }
    }
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("revokes the stored token on app/uninstalled, idempotently", async () => {
    const { store, vault, removals } = memoryStore();
    const app = buildApp(store);
    const body = JSON.stringify({ id: 1, myshopify_domain: SHOP });

    const first = await post(app, "app/uninstalled", body);
    expect(first.status).toBe(200);
    expect([...(vault.get("org_a")?.keys() ?? [])]).toEqual(["MY_API_KEY"]);
    // Another shop's connection is untouched.
    expect(vault.get("org_b")?.get(SHOPIFY_ACCESS_TOKEN_SECRET)).toBe(
      "shpat_b",
    );
    expect(removals).toEqual([
      {
        workspaceId: "org_a",
        shop: SHOP,
        topic: "app/uninstalled",
        triggeredAt: null,
      },
    ]);

    const again = await post(app, "app/uninstalled", body);
    expect(again.status).toBe(200);
    expect(removals).toHaveLength(1);
  });

  it("passes X-Shopify-Triggered-At to the store, so a late uninstall of an earlier install can be told apart", async () => {
    const body = JSON.stringify({ id: 1, myshopify_domain: SHOP });
    const at = "2026-12-09T10:15:30.123456789Z";
    for (const [header, expected] of [
      [at, new Date("2026-12-09T10:15:30.123Z")],
      ["yesterday-ish", null],
    ] as const) {
      const { store, removals } = memoryStore();
      await post(buildApp(store), "app/uninstalled", body, sign(body), {
        "x-shopify-triggered-at": header,
      });
      expect(removals).toEqual([
        {
          workspaceId: "org_a",
          shop: SHOP,
          topic: "app/uninstalled",
          triggeredAt: expected,
        },
      ]);
    }
  });

  it("deletes the shop's credentials and order data on shop/redact", async () => {
    const { store, vault } = memoryStore();
    const { orderData, calls } = memoryOrderData();
    const body = JSON.stringify({ shop_id: 1, shop_domain: SHOP });
    const response = await post(
      buildApp(store, SECRET, orderData),
      "shop/redact",
      body,
    );
    expect(response.status).toBe(200);
    expect(vault.get("org_a")?.has(SHOPIFY_ACCESS_TOKEN_SECRET)).toBe(false);
    expect(calls).toEqual([
      { kind: "erase", shop: SHOP, orderIds: null, topic: "shop/redact" },
    ]);
  });

  it("keeps what the owner's current install stored when shop/redact leaves it connected", async () => {
    const authorizedAt = new Date("2026-12-09T10:00:00.000Z");
    const { store } = memoryStore();
    const keptStore: ShopifyCredentialStore = {
      ...store,
      disconnectShop: async () => ({
        status: "kept",
        workspaceId: "org_a",
        authorizedAt,
      }),
    };
    const { orderData, calls } = memoryOrderData();
    const body = JSON.stringify({ shop_id: 1, shop_domain: SHOP });
    const response = await post(
      buildApp(keptStore, SECRET, orderData),
      "shop/redact",
      body,
    );
    expect(response.status).toBe(200);
    expect(calls).toEqual([
      {
        kind: "erase",
        shop: SHOP,
        orderIds: null,
        topic: "shop/redact",
        keep: { workspaceId: "org_a", since: authorizedAt },
      },
    ]);
  });

  it("keeps the order data on app/uninstalled (shop/redact follows)", async () => {
    const { store } = memoryStore();
    const { orderData, calls } = memoryOrderData();
    const body = JSON.stringify({ id: 1, myshopify_domain: SHOP });
    await post(buildApp(store, SECRET, orderData), "app/uninstalled", body);
    expect(calls).toEqual([]);
  });

  it("erases the listed orders' data on customers/redact and reports it on customers/data_request", async () => {
    const { store, removals } = memoryStore();
    const { orderData, calls } = memoryOrderData();
    const app = buildApp(store, SECRET, orderData);
    const customer = { id: 1, email: "buyer@example.com", phone: null };
    const redact = JSON.stringify({
      shop_domain: SHOP,
      customer,
      orders_to_redact: [1001, "1002"],
    });
    const request = JSON.stringify({
      shop_domain: SHOP,
      customer,
      orders_requested: [1003],
      data_request: { id: 9 },
    });
    expect((await post(app, "customers/redact", redact)).status).toBe(200);
    expect((await post(app, "customers/data_request", request)).status).toBe(
      200,
    );
    expect(calls).toEqual([
      {
        kind: "erase",
        shop: SHOP,
        orderIds: [1001, "1002"],
        topic: "customers/redact",
      },
      {
        kind: "report",
        shop: SHOP,
        orderIds: [1003],
        topic: "customers/data_request",
      },
    ]);
    // A customer request never disconnects the store.
    expect(removals).toEqual([]);
    // Unsigned: nothing is erased.
    expect((await post(app, "customers/redact", redact, null)).status).toBe(
      401,
    );
    expect(calls).toHaveLength(2);
  });

  it("acknowledges an unknown topic without changes", async () => {
    const { store, removals } = memoryStore();
    const body = JSON.stringify({});
    const response = await post(buildApp(store), "products/update", body);
    expect(response.status).toBe(200);
    expect(removals).toEqual([]);
  });
});

describe("Shopify order webhooks (#532)", () => {
  function orderApp(store: ShopifyCredentialStore) {
    return new Hono().route(
      "/webhooks",
      createShopifyWebhookRouter({ getClientSecret: () => SECRET, store }),
    );
  }

  it("hands each order topic to the workspace connected to the shop", async () => {
    const seen: { workspaceId: string; event: ShopifyOrderEvent }[] = [];
    const { store } = memoryStore(async (workspaceId, event) => {
      seen.push({ workspaceId, event });
    });
    const app = orderApp(store);
    for (const [topic, fixture] of [
      ["orders/create", ordersCreate],
      ["orders/fulfilled", ordersFulfilled],
    ] as const) {
      const response = await post(app, topic, JSON.stringify(fixture));
      expect(response.status).toBe(200);
    }
    expect(seen).toEqual([
      {
        workspaceId: "org_a",
        event: expect.objectContaining({
          topic: "orders/create",
          shop: SHOP,
          order: expect.objectContaining({ id: 5512345678901, name: "#1001" }),
        }),
      },
      {
        workspaceId: "org_a",
        event: expect.objectContaining({ topic: "orders/fulfilled" }),
      },
    ]);
  });

  it("acts on nothing unsigned, for an unknown shop, or without an order", async () => {
    const seen: string[] = [];
    const { store } = memoryStore(async (workspaceId) => {
      seen.push(workspaceId);
    });
    const app = orderApp(store);
    const body = JSON.stringify(ordersCreate);
    expect((await post(app, "orders/create", body, null)).status).toBe(401);
    expect(
      (await post(app, "orders/create", body, sign(body, "other"))).status,
    ).toBe(401);
    const unknownShop = await app.request("/webhooks", {
      method: "POST",
      headers: {
        "x-shopify-topic": "orders/create",
        "x-shopify-shop-domain": "unknown-store.myshopify.com",
        "x-shopify-hmac-sha256": sign(body),
      },
      body,
    });
    expect(unknownShop.status).toBe(200);
    const notAnOrder = JSON.stringify({ shop_domain: SHOP });
    expect((await post(app, "orders/create", notAnOrder)).status).toBe(200);
    expect(seen).toEqual([]);
  });

  it("answers 500 when the workspace fails, so Shopify retries", async () => {
    const { store } = memoryStore(async () => {
      throw new Error("database down");
    });
    const app = orderApp(store).onError((_error, c) =>
      c.json({ error: "internal" }, 500),
    );
    const response = await post(
      app,
      "orders/create",
      JSON.stringify(ordersCreate),
    );
    expect(response.status).toBe(500);
  });
});

describe("handleShopifyCustomerRequest", () => {
  it("acts on nothing without orders, for another shop domain, or another body", async () => {
    const { orderData, calls } = memoryOrderData();
    const handle = (shop: string, topic: string, body: unknown) =>
      handleShopifyCustomerRequest(
        shop,
        topic,
        Buffer.from(typeof body === "string" ? body : JSON.stringify(body)),
        orderData,
      );
    await expect(
      handle(SHOP, "customers/redact", { orders_to_redact: [] }),
    ).resolves.toBe(0);
    await expect(
      handle(SHOP, "customers/data_request", { customer: { id: 1 } }),
    ).resolves.toBe(0);
    await expect(
      handle("evil.com", "customers/redact", { orders_to_redact: [1] }),
    ).resolves.toBe(0);
    await expect(
      handle(SHOP, "customers/redact", { orders_to_redact: ["1; drop"] }),
    ).resolves.toBe(0);
    await expect(handle(SHOP, "customers/redact", "not json")).resolves.toBe(0);
    await expect(
      handle(SHOP, "orders/create", { orders_to_redact: [1] }),
    ).resolves.toBe(0);
    expect(calls).toEqual([]);
  });
});

describe("Shopify order values", () => {
  it("reads the phone, name, number, total and tracking from the fixtures", () => {
    const created = shopifyOrderSchema.parse(ordersCreate);
    expect(shopifyOrderRecipient(created)).toEqual({
      phone: "+966500000001",
      address: null,
    });
    expect(shopifyOrderValues(created, null)).toMatchObject({
      customer_name: "Sara",
      order_number: "#1001",
      order_total: "149.00 SAR",
      order_status_url: expect.stringContaining("/orders/"),
      tracking_number: null,
      tracking_url: null,
    });
    const fulfilled = shopifyOrderSchema.parse(ordersFulfilled);
    expect(shopifyOrderValues(fulfilled, null)).toMatchObject({
      tracking_number: "SMSA123456",
      tracking_url: "https://track.example.com/SMSA123456",
    });
  });

  it("names the buyer from the customer, else the billing address, else the contact", () => {
    const order = shopifyOrderSchema.parse({
      ...ordersCreate,
      customer: { ...ordersCreate.customer, first_name: null },
      shipping_address: {
        ...ordersCreate.shipping_address,
        first_name: "Huda",
      },
    });
    expect(shopifyOrderValues(order, "Noura").customer_name).toBe("Sara");
    const unnamed = shopifyOrderSchema.parse({
      ...ordersCreate,
      customer: { ...ordersCreate.customer, first_name: null },
      billing_address: null,
    });
    expect(shopifyOrderValues(unnamed, "Noura").customer_name).toBe("Noura");
  });

  it("an address phone (maybe a gift's recipient) gets that address's name and none of the buyer's total or order link", () => {
    // The buyer gave only an email; the order ships to someone else.
    const gift = shopifyOrderSchema.parse({
      ...ordersFulfilled,
      phone: null,
      customer: { ...ordersFulfilled.customer, phone: null },
      shipping_address: {
        ...ordersFulfilled.shipping_address,
        first_name: "Huda",
        phone: "+966 50 111 2222",
      },
    });
    expect(shopifyOrderRecipient(gift)).toMatchObject({
      phone: "+966 50 111 2222",
      address: expect.objectContaining({ first_name: "Huda" }),
    });
    expect(shopifyOrderValues(gift, "Noura")).toMatchObject({
      customer_name: "Huda",
      order_number: "#1001",
      order_total: null,
      order_status_url: null,
      tracking_url: "https://track.example.com/SMSA123456",
    });
    // Without a name on that address: the contact's own name, never the buyer's.
    const unnamed = shopifyOrderSchema.parse({
      id: 1,
      customer: { first_name: "Sara", phone: null },
      shipping_address: { first_name: " ", phone: "00966 50 111 2222" },
    });
    expect(shopifyOrderRecipient(unnamed).phone).toBe("00966 50 111 2222");
    expect(shopifyOrderValues(unnamed, "Noura").customer_name).toBe("Noura");
    expect(shopifyOrderValues(unnamed, null).customer_name).toBeNull();
    // The billing address's phone is treated the same way.
    const billing = shopifyOrderSchema.parse({
      id: 2,
      total_price: "10.00",
      currency: "SAR",
      order_status_url: "https://demo-store.myshopify.com/orders/1",
      billing_address: { first_name: "Reem", phone: "+966501113333" },
    });
    expect(shopifyOrderValues(billing, null)).toMatchObject({
      customer_name: "Reem",
      order_total: null,
      order_status_url: null,
    });
  });
});

describe("internationalPhone", () => {
  it("keeps international numbers and never guesses a country code", () => {
    expect(internationalPhone("+966 50 111-2222")).toBe("+966501112222");
    expect(internationalPhone("00966 (50) 111 2222")).toBe("+966501112222");
    expect(internationalPhone("0501112222")).toBeNull();
    expect(internationalPhone("+0123")).toBeNull();
    expect(internationalPhone(null)).toBeNull();
  });
});

describe("disconnectShopifyShop", () => {
  it("ignores a domain that is not a myshopify.com shop", async () => {
    const { store, removals } = memoryStore();
    await expect(
      disconnectShopifyShop("evil.com", "app/uninstalled", store),
    ).resolves.toEqual({ status: "not_connected" });
    expect(removals).toEqual([]);
  });
});
