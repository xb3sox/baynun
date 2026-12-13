import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { isIntegrationSecretName } from "../../tools/secrets-vault";
import {
  buildShopifyInstallUrl,
  createShopifyState,
  exchangeShopifyCode,
  lookupShopifyOrder,
  normalizeShopDomain,
  revokeShopifyAccess,
  SHOPIFY_ACCESS_TOKEN_SECRET,
  SHOPIFY_SHOP_DOMAIN_SECRET,
  subscribeShopifyOrderWebhooks,
  verifyShopifyCallbackHmac,
  verifyShopifyState,
} from "./service";

import type {
  SafeHttpDeps,
  SafeHttpRequestDispatchInput,
} from "../../core/safe-http";

const SHOP = "demo-store.myshopify.com";
const SECRET = "state-signing-secret-for-tests-only";

function mockShopify(
  handler: (input: SafeHttpRequestDispatchInput) => {
    status: number;
    body: unknown;
  },
): {
  deps: { safeHttpDeps: SafeHttpDeps };
  calls: SafeHttpRequestDispatchInput[];
} {
  const calls: SafeHttpRequestDispatchInput[] = [];
  return {
    calls,
    deps: {
      safeHttpDeps: {
        resolveDns: async () => [{ address: "23.227.38.65", family: 4 }],
        requestImpl: async (input) => {
          calls.push(input);
          const { status, body } = handler(input);
          return {
            status,
            headers: { "content-type": "application/json" },
            bodyBuffer: Buffer.from(JSON.stringify(body)),
          };
        },
      },
    },
  };
}

const ORDER = {
  name: "#1001",
  email: "Buyer@Example.com",
  created_at: "2026-11-01T10:00:00Z",
  financial_status: "paid",
  fulfillment_status: "fulfilled",
  total_price: "149.00",
  currency: "SAR",
  cancelled_at: null,
  customer: { phone: "+966500000000" },
  fulfillments: [
    {
      tracking_numbers: ["TRK123"],
      tracking_urls: ["https://track.example.com/TRK123"],
    },
  ],
};

describe("Shopify OAuth", () => {
  it("accepts only myshopify.com shop domains", () => {
    expect(normalizeShopDomain("https://Demo-Store.myshopify.com/")).toBe(SHOP);
    for (const bad of [
      "evil.com",
      "demo.myshopify.com.evil.com",
      "demo.myshopify.com:8443",
      "demo.myshopify.com/admin",
      "127.0.0.1",
    ]) {
      expect(() => normalizeShopDomain(bad)).toThrow(/myshopify\.com/);
    }
  });

  it("builds the install URL with scopes, redirect and state", () => {
    const url = new URL(
      buildShopifyInstallUrl({
        shop: SHOP,
        clientId: "client-1",
        redirectUri:
          "https://app.example.com/api/integrations/shopify/callback",
        state: "abc",
      }),
    );
    expect(url.origin).toBe(`https://${SHOP}`);
    expect(url.pathname).toBe("/admin/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("client-1");
    expect(url.searchParams.get("scope")).toBe("read_orders");
    expect(url.searchParams.get("state")).toBe("abc");
  });

  it("round-trips signed state and rejects tampering or expiry", () => {
    const now = 1_000_000;
    const state = createShopifyState(
      { workspaceId: "org_1", userId: "user_1", shop: SHOP },
      SECRET,
      now,
    );
    expect(verifyShopifyState(state, SECRET, now + 1000)).toMatchObject({
      workspaceId: "org_1",
      userId: "user_1",
      shop: SHOP,
    });
    expect(() => verifyShopifyState(state, "other-secret", now)).toThrow(
      /invalid or expired/,
    );
    expect(() =>
      verifyShopifyState(state, SECRET, now + 11 * 60 * 1000),
    ).toThrow(/invalid or expired/);

    const [payload, signature] = state.split(".");
    const forged = Buffer.from(
      JSON.stringify({
        workspaceId: "org_victim",
        userId: "user_1",
        shop: SHOP,
        nonce: "x",
        expiresAt: now + 60_000,
      }),
    ).toString("base64url");
    expect(payload).toBeTruthy();
    expect(() =>
      verifyShopifyState(`${forged}.${signature}`, SECRET, now),
    ).toThrow(/invalid or expired/);
  });

  it("verifies the callback HMAC over sorted params", () => {
    const params = {
      code: "auth-code",
      shop: SHOP,
      state: "s",
      timestamp: "1700000000",
    };
    const message =
      "code=auth-code&shop=demo-store.myshopify.com&state=s&timestamp=1700000000";
    const hmac = createHmac("sha256", "client-secret")
      .update(message)
      .digest("hex");

    expect(
      verifyShopifyCallbackHmac({ ...params, hmac }, "client-secret"),
    ).toBe(true);
    expect(
      verifyShopifyCallbackHmac(
        { ...params, code: "other", hmac },
        "client-secret",
      ),
    ).toBe(false);
    expect(verifyShopifyCallbackHmac(params, "client-secret")).toBe(false);
  });

  it("exchanges the code for an access token at the shop only", async () => {
    const { deps, calls } = mockShopify(() => ({
      status: 200,
      body: { access_token: "shpat_test_token", scope: "read_orders" },
    }));

    const token = await exchangeShopifyCode(
      {
        shop: SHOP,
        code: "auth-code",
        clientId: "client-1",
        clientSecret: "client-secret",
      },
      deps,
    );

    expect(token).toBe("shpat_test_token");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.toString()).toBe(
      `https://${SHOP}/admin/oauth/access_token`,
    );
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      client_id: "client-1",
      client_secret: "client-secret",
      code: "auth-code",
    });
  });

  it("fails closed when the token exchange is rejected", async () => {
    const { deps } = mockShopify(() => ({
      status: 400,
      body: { error: "invalid_request" },
    }));
    await expect(
      exchangeShopifyCode(
        { shop: SHOP, code: "x", clientId: "c", clientSecret: "s" },
        deps,
      ),
    ).rejects.toMatchObject({ status: 502 });
  });
});

describe("Shopify order lookup", () => {
  it("returns a minimal order summary with tracking", async () => {
    const { deps, calls } = mockShopify(() => ({
      status: 200,
      body: { orders: [ORDER] },
    }));

    const order = await lookupShopifyOrder(
      {
        shop: SHOP,
        accessToken: "shpat_test_token",
        orderNumber: "1001",
        email: "buyer@example.com",
      },
      deps,
    );

    expect(order).toEqual({
      orderNumber: "#1001",
      createdAt: "2026-11-01T10:00:00Z",
      financialStatus: "paid",
      fulfillmentStatus: "fulfilled",
      totalPrice: "149.00",
      currency: "SAR",
      cancelledAt: null,
      trackingNumbers: ["TRK123"],
      trackingUrls: ["https://track.example.com/TRK123"],
    });
    expect(order).not.toHaveProperty("email");

    const request = calls[0];
    expect(request?.method).toBe("GET");
    expect(request?.headers["x-shopify-access-token"]).toBe("shpat_test_token");
    expect(request?.url.pathname).toBe("/admin/api/2025-07/orders.json");
    expect(request?.url.searchParams.get("name")).toBe("#1001");
    expect(request?.url.searchParams.get("status")).toBe("any");
  });

  it("returns null when the email does not match the order", async () => {
    const { deps } = mockShopify(() => ({
      status: 200,
      body: { orders: [ORDER] },
    }));
    await expect(
      lookupShopifyOrder(
        {
          shop: SHOP,
          accessToken: "t",
          orderNumber: "#1001",
          email: "someone-else@example.com",
        },
        deps,
      ),
    ).resolves.toBeNull();
  });

  it("returns null when no order matches and errors on remote failure", async () => {
    const empty = mockShopify(() => ({ status: 200, body: { orders: [] } }));
    await expect(
      lookupShopifyOrder(
        {
          shop: SHOP,
          accessToken: "t",
          orderNumber: "9999",
          email: "buyer@example.com",
        },
        empty.deps,
      ),
    ).resolves.toBeNull();

    const failing = mockShopify(() => ({
      status: 401,
      body: { errors: "Invalid API key or access token" },
    }));
    await expect(
      lookupShopifyOrder(
        {
          shop: SHOP,
          accessToken: "t",
          orderNumber: "1001",
          email: "buyer@example.com",
        },
        failing.deps,
      ),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("requires an email so callers cannot enumerate other customers' orders", async () => {
    const { deps, calls } = mockShopify(() => ({
      status: 200,
      body: { orders: [ORDER] },
    }));
    await expect(
      lookupShopifyOrder(
        { shop: SHOP, accessToken: "t", orderNumber: "1001", email: "  " },
        deps,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(0);
  });

  it("does not match orders without an email", async () => {
    const { deps } = mockShopify(() => ({
      status: 200,
      body: { orders: [{ ...ORDER, email: null }] },
    }));
    await expect(
      lookupShopifyOrder(
        {
          shop: SHOP,
          accessToken: "t",
          orderNumber: "1001",
          email: "buyer@example.com",
        },
        deps,
      ),
    ).resolves.toBeNull();
  });
});

describe("Shopify credentials", () => {
  it("stores credentials under reserved names users cannot create or reference", () => {
    for (const name of [
      SHOPIFY_ACCESS_TOKEN_SECRET,
      SHOPIFY_SHOP_DOMAIN_SECRET,
    ]) {
      expect(isIntegrationSecretName(name)).toBe(true);
      // Same pattern as the secrets router and `secret:NAME` header refs.
      expect(name).not.toMatch(/^[A-Z][A-Z0-9_]{1,63}$/);
    }
    expect(isIntegrationSecretName("SHOPIFY_ACCESS_TOKEN")).toBe(false);
  });

  it("revokes the access token at the shop on disconnect", async () => {
    const { deps, calls } = mockShopify(() => ({ status: 200, body: {} }));
    await expect(
      revokeShopifyAccess({ shop: SHOP, accessToken: "shpat_x" }, deps),
    ).resolves.toBe(true);
    expect(calls[0]?.method).toBe("DELETE");
    expect(calls[0]?.url.origin).toBe(`https://${SHOP}`);
    expect(calls[0]?.url.pathname).toBe("/admin/api_permissions/current.json");
    expect(calls[0]?.headers["x-shopify-access-token"]).toBe("shpat_x");
  });

  it("treats an already revoked token as revoked and reports other failures", async () => {
    const gone = mockShopify(() => ({ status: 401, body: {} }));
    await expect(
      revokeShopifyAccess({ shop: SHOP, accessToken: "t" }, gone.deps),
    ).resolves.toBe(true);
    const down = mockShopify(() => ({ status: 503, body: {} }));
    await expect(
      revokeShopifyAccess({ shop: SHOP, accessToken: "t" }, down.deps),
    ).resolves.toBe(false);
  });
});

const topicOf = (body: string | undefined) =>
  (JSON.parse(body ?? "{}") as { webhook: { topic: string } }).webhook.topic;

describe("Shopify order webhook subscription (#532)", () => {
  const ADDRESS = "https://app.example.com/api/integrations/shopify/webhooks";
  const TOPICS = ["orders/create", "orders/fulfilled"];

  it("subscribes each order topic to the app's webhook URL at the shop only", async () => {
    const { deps, calls } = mockShopify(() => ({
      status: 201,
      body: { webhook: { id: 1 } },
    }));
    await expect(
      subscribeShopifyOrderWebhooks(
        {
          shop: SHOP,
          accessToken: "shpat_x",
          address: ADDRESS,
          topics: TOPICS,
        },
        deps,
      ),
    ).resolves.toEqual(TOPICS);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url.toString()).toBe(
      `https://${SHOP}/admin/api/2025-07/webhooks.json`,
    );
    expect(calls[0]?.headers["x-shopify-access-token"]).toBe("shpat_x");
    expect(JSON.parse(calls[1]?.body ?? "{}")).toEqual({
      webhook: { topic: "orders/fulfilled", address: ADDRESS, format: "json" },
    });
  });

  it("counts an existing subscription and leaves out a refused topic", async () => {
    const { deps } = mockShopify((input) =>
      topicOf(input.body) === "orders/create"
        ? {
            status: 422,
            body: {
              errors: { address: ["for this topic has already been taken"] },
            },
          }
        : {
            status: 422,
            body: { errors: { topic: ["protected customer data access"] } },
          },
    );
    await expect(
      subscribeShopifyOrderWebhooks(
        { shop: SHOP, accessToken: "t", address: ADDRESS, topics: TOPICS },
        deps,
      ),
    ).resolves.toEqual(["orders/create"]);
  });
});
