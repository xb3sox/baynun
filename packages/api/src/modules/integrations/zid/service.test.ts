import { describe, expect, it } from "vitest";

import { isIntegrationSecretName } from "../../tools/secrets-vault";
import {
  buildZidInstallUrl,
  createZidState,
  exchangeZidCode,
  fetchZidStoreProfile,
  lookupZidOrder,
  refreshZidTokens,
  subscribeZidWebhooks,
  verifyZidState,
  verifyZidWebhookAuthorization,
  ZID_AUTHORIZATION_SECRET,
  ZID_MANAGER_TOKEN_SECRET,
  ZID_ORDER_EVENTS,
  ZID_PRODUCT_EVENTS,
  ZID_REFRESH_TOKEN_SECRET,
  ZID_STORE_ID_SECRET,
  ZID_TOKEN_EXPIRES_AT_SECRET,
  ZID_TOKEN_ISSUED_AT_SECRET,
  zidStoreMarker,
  zidWebhookAuthorization,
} from "./service";

import type {
  SafeHttpDeps,
  SafeHttpRequestDispatchInput,
} from "../../core/safe-http";

const SECRET = "state-signing-secret-for-tests-only";
const target = (event: string) =>
  `https://app.example/api/integrations/zid/webhook?event=${event}&store=3`;
const WEBHOOK_SECRET = "zid-webhook-secret-for-tests";
const CREDENTIALS = {
  authorization: "jwt-authorization",
  managerToken: "manager-token",
  storeId: "3",
};

/** A fake Zid: answers by request, records every request. Never the network. */
function mockZid(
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
        resolveDns: async () => [{ address: "104.18.20.10", family: 4 }],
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

const TOKENS = {
  token_type: "Bearer",
  expires_in: 94_608_000,
  authorization: "jwt-authorization-new",
  access_token: "manager-token-new",
  refresh_token: "refresh-token-new",
};

const ORDER = {
  id: 60407024,
  code: "YMK3VPgkhy",
  store_id: 3,
  currency_code: "SAR",
  order_status: { name: "جديد", code: "new" },
  customer: { id: 1441, name: "Sara", mobile: "966557777777" },
  order_total: "124.15",
  created_at: "2025-11-12 08:57:35",
};

describe("Zid OAuth", () => {
  it("builds the install URL with the redirect, code response and state", () => {
    const url = new URL(
      buildZidInstallUrl({
        clientId: "client-1",
        redirectUri: "https://app.example/api/integrations/zid/callback",
        state: "abc.def",
      }),
    );
    expect(url.origin + url.pathname).toBe(
      "https://oauth.zid.sa/oauth/authorize",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "client-1",
      redirect_uri: "https://app.example/api/integrations/zid/callback",
      response_type: "code",
      state: "abc.def",
    });
  });

  it("round-trips signed state and rejects tampering or expiry", () => {
    const now = 1_700_000_000_000;
    const state = createZidState(
      { workspaceId: "ws-1", userId: "user-1" },
      SECRET,
      now,
    );
    expect(verifyZidState(state, SECRET, now + 1000)).toMatchObject({
      workspaceId: "ws-1",
      userId: "user-1",
    });
    const [payload] = state.split(".");
    expect(() => verifyZidState(`${payload}.AAAA`, SECRET, now)).toThrow(
      "invalid or expired",
    );
    expect(() => verifyZidState(state, "another-secret-value", now)).toThrow(
      "invalid or expired",
    );
    expect(() => verifyZidState(state, SECRET, now + 11 * 60_000)).toThrow(
      "invalid or expired",
    );
  });

  it("exchanges the code with a form post and keeps both tokens", async () => {
    const zid = mockZid(() => ({ status: 200, body: TOKENS }));
    const tokens = await exchangeZidCode(
      {
        clientId: "client-1",
        clientSecret: "client-secret-value",
        code: "code-1",
        redirectUri: "https://app.example/cb",
      },
      { ...zid.deps, now: 1000 },
    );
    expect(tokens).toEqual({
      authorization: "jwt-authorization-new",
      managerToken: "manager-token-new",
      refreshToken: "refresh-token-new",
      expiresAt: 1000 + 94_608_000_000,
      issuedAt: 1000,
    });
    const [call] = zid.calls;
    expect(call?.url.toString()).toBe("https://oauth.zid.sa/oauth/token");
    expect(call?.method).toBe("POST");
    expect(Object.fromEntries(new URLSearchParams(call?.body ?? ""))).toEqual({
      grant_type: "authorization_code",
      client_id: "client-1",
      client_secret: "client-secret-value",
      redirect_uri: "https://app.example/cb",
      code: "code-1",
    });
  });

  it("refreshes with the refresh token and returns the new set", async () => {
    const zid = mockZid(() => ({ status: 200, body: TOKENS }));
    const tokens = await refreshZidTokens(
      {
        clientId: "client-1",
        clientSecret: "client-secret-value",
        refreshToken: "refresh-old",
      },
      zid.deps,
    );
    expect(tokens.refreshToken).toBe("refresh-token-new");
    const form = new URLSearchParams(zid.calls[0]?.body ?? "");
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe("refresh-old");
    expect(form.has("redirect_uri")).toBe(false);
  });

  it("calls a refused grant a rejected token, and other failures a failed request", async () => {
    const input = {
      clientId: "client-1",
      clientSecret: "client-secret-value",
      refreshToken: "refresh-old",
    };
    await expect(
      refreshZidTokens(
        input,
        mockZid(() => ({ status: 401, body: { message: "invalid" } })).deps,
      ),
    ).rejects.toMatchObject({ code: "zid.token_rejected" });
    await expect(
      refreshZidTokens(input, mockZid(() => ({ status: 500, body: {} })).deps),
    ).rejects.toMatchObject({ code: "zid.token_request_failed" });
    await expect(
      refreshZidTokens(
        input,
        // No `authorization` token: Zid's answer is unusable.
        mockZid(() => ({
          status: 200,
          body: { ...TOKENS, authorization: undefined },
        })).deps,
      ),
    ).rejects.toMatchObject({ code: "zid.token_request_failed" });
  });
});

describe("Zid store API", () => {
  it("sends both tokens on every call and reads the store id from the profile", async () => {
    const zid = mockZid(() => ({
      status: 200,
      body: {
        status: "object",
        user: {
          id: 3,
          store: {
            id: 3,
            title: "متجر أسامة",
            url: "https://osama.zid.store/",
          },
        },
      },
    }));
    expect(await fetchZidStoreProfile(CREDENTIALS, zid.deps)).toEqual({
      id: "3",
      name: "متجر أسامة",
      url: "https://osama.zid.store/",
      email: null,
    });
    const [call] = zid.calls;
    expect(call?.url.toString()).toBe(
      "https://api.zid.sa/v1/managers/account/profile",
    );
    expect(call?.headers).toMatchObject({
      authorization: "Bearer jwt-authorization",
      "x-manager-token": "manager-token",
      "accept-language": "en",
    });
  });

  it("reports a rejected token as a reconnect error", async () => {
    await expect(
      fetchZidStoreProfile(
        CREDENTIALS,
        mockZid(() => ({ status: 401, body: {} })).deps,
      ),
    ).rejects.toMatchObject({ code: "zid.unauthorized" });
  });

  it("subscribes the product webhooks with Basic auth and the event on the URL", async () => {
    const zid = mockZid((input) => ({
      status:
        (JSON.parse(input.body ?? "{}") as { event?: string }).event ===
        "product.delete"
          ? 422
          : 200,
      body: {},
    }));
    const refused = await subscribeZidWebhooks(
      {
        ...CREDENTIALS,
        targetUrl: "https://app.example/api/integrations/zid/webhook",
        webhookSecret: WEBHOOK_SECRET,
      },
      zid.deps,
    );
    expect(refused).toEqual(["product.delete"]);
    expect(zid.calls.filter((call) => call.method === "POST")).toHaveLength(
      ZID_PRODUCT_EVENTS.length,
    );
    const post = zid.calls.find((call) => call.method === "POST");
    const body = JSON.parse(post?.body ?? "{}");
    expect(post?.url.toString()).toBe(
      "https://api.zid.sa/v1/managers/webhooks",
    );
    expect(body).toEqual({
      event: "product.update",
      target_url:
        "https://app.example/api/integrations/zid/webhook?event=product.update&store=3",
      original_id: "baynun-product.update",
      username: "baynun",
      password: WEBHOOK_SECRET,
    });
  });

  it("subscribes the order webhooks, skipping one Zid already has for our URL", async () => {
    const zid = mockZid((input) =>
      input.method === "GET"
        ? {
            status: 200,
            body: {
              data: [
                { event: "order.create", target_url: target("order.create") },
                // Same event, another app's URL: not ours.
                {
                  event: "order.status.update",
                  target_url: "https://other.example/hook",
                },
              ],
            },
          }
        : { status: 201, body: {} },
    );
    const refused = await subscribeZidWebhooks(
      {
        ...CREDENTIALS,
        targetUrl: "https://app.example/api/integrations/zid/webhook",
        webhookSecret: WEBHOOK_SECRET,
        events: ZID_ORDER_EVENTS,
      },
      zid.deps,
    );
    expect(refused).toEqual([]);
    expect(
      zid.calls
        .filter((call) => call.method === "POST")
        .map(
          (call) => (JSON.parse(call.body ?? "{}") as { event?: string }).event,
        ),
    ).toEqual(["order.status.update"]);
  });

  it("registers every event when Zid's list cannot be read, and reports a refusal", async () => {
    const zid = mockZid((input) =>
      input.method === "GET"
        ? { status: 500, body: {} }
        : { status: 422, body: {} },
    );
    await expect(
      subscribeZidWebhooks(
        {
          ...CREDENTIALS,
          targetUrl: "https://app.example/api/integrations/zid/webhook",
          webhookSecret: WEBHOOK_SECRET,
          events: ["order.create"],
        },
        zid.deps,
      ),
    ).resolves.toEqual(["order.create"]);
  });
});

describe("Zid order lookup", () => {
  it("returns a minimal summary when the phone matches", async () => {
    const zid = mockZid(() => ({ status: 200, body: { orders: [ORDER] } }));
    const order = await lookupZidOrder(
      {
        ...CREDENTIALS,
        orderNumber: "#60407024",
        phone: "0557777777",
        language: "ar",
      },
      zid.deps,
    );
    expect(order).toEqual({
      referenceId: "60407024",
      status: "جديد",
      statusSlug: "new",
      createdAt: "2025-11-12 08:57:35",
      total: 124.15,
      currency: "SAR",
    });
    const [call] = zid.calls;
    expect(call?.url.pathname).toBe("/v1/managers/store/orders");
    expect(call?.url.searchParams.get("order_id")).toBe("60407024");
    expect(call?.headers["accept-language"]).toBe("ar");
  });

  it("treats a phone mismatch exactly like a missing order", async () => {
    const zid = mockZid(() => ({ status: 200, body: { orders: [ORDER] } }));
    expect(
      await lookupZidOrder(
        { ...CREDENTIALS, orderNumber: "60407024", phone: "0551111111" },
        zid.deps,
      ),
    ).toBeNull();
    // Same national number in another country is not a match either.
    expect(
      await lookupZidOrder(
        { ...CREDENTIALS, orderNumber: "60407024", phone: "+971557777777" },
        zid.deps,
      ),
    ).toBeNull();
  });

  it("ignores orders whose id differs from the one asked", async () => {
    const zid = mockZid(() => ({
      status: 200,
      body: { orders: [{ ...ORDER, id: 99 }] },
    }));
    expect(
      await lookupZidOrder(
        { ...CREDENTIALS, orderNumber: "60407024", phone: "0557777777" },
        zid.deps,
      ),
    ).toBeNull();
  });

  it("reports a revoked token as a reconnect error", async () => {
    await expect(
      lookupZidOrder(
        { ...CREDENTIALS, orderNumber: "60407024", phone: "0557777777" },
        mockZid(() => ({ status: 401, body: {} })).deps,
      ),
    ).rejects.toMatchObject({ code: "zid.unauthorized" });
  });
});

describe("Zid webhook authorization", () => {
  it("accepts the Basic auth Baynun registered", () => {
    expect(
      verifyZidWebhookAuthorization(
        zidWebhookAuthorization(WEBHOOK_SECRET),
        WEBHOOK_SECRET,
      ),
    ).toBe(true);
    expect(zidWebhookAuthorization(WEBHOOK_SECRET)).toBe(
      `Basic ${Buffer.from(`baynun:${WEBHOOK_SECRET}`).toString("base64")}`,
    );
  });

  it("rejects missing or wrong credentials", () => {
    expect(verifyZidWebhookAuthorization(undefined, WEBHOOK_SECRET)).toBe(
      false,
    );
    expect(
      verifyZidWebhookAuthorization(
        zidWebhookAuthorization("another-secret-value"),
        WEBHOOK_SECRET,
      ),
    ).toBe(false);
    expect(
      verifyZidWebhookAuthorization(`Bearer ${WEBHOOK_SECRET}`, WEBHOOK_SECRET),
    ).toBe(false);
  });
});

describe("Zid vault names", () => {
  it("are integration-owned, so generic tools can never read them", () => {
    for (const name of [
      ZID_AUTHORIZATION_SECRET,
      ZID_MANAGER_TOKEN_SECRET,
      ZID_REFRESH_TOKEN_SECRET,
      ZID_TOKEN_EXPIRES_AT_SECRET,
      ZID_TOKEN_ISSUED_AT_SECRET,
      ZID_STORE_ID_SECRET,
      zidStoreMarker("3"),
    ]) {
      expect(isIntegrationSecretName(name)).toBe(true);
    }
  });
});
