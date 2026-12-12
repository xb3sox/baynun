import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { isIntegrationSecretName } from "../../tools/secrets-vault";
import {
  SALLA_ACCESS_TOKEN_SECRET,
  SALLA_MERCHANT_ID_SECRET,
  SALLA_REFRESH_TOKEN_SECRET,
  SALLA_TOKEN_EXPIRES_AT_SECRET,
  sallaMerchantMarker,
  buildSallaInstallUrl,
  createSallaState,
  exchangeSallaCode,
  fetchSallaMerchantId,
  lookupSallaOrder,
  refreshSallaTokens,
  verifySallaState,
  verifySallaWebhookSignature,
} from "./service";

import type {
  SafeHttpDeps,
  SafeHttpRequestDispatchInput,
} from "../../core/safe-http";

const SECRET = "state-signing-secret-for-tests-only";

function mockSalla(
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

const ORDER = {
  id: 3155923424,
  reference_id: 279766354,
  status: { name: "بإنتظار المراجعة", slug: "under_review" },
  date: { date: "2026-08-24 17:38:20.000000" },
  amounts: { total: { amount: 230, currency: "SAR" } },
  customer: { mobile: 557777777, mobile_code: "+966" },
};

const TOKEN_BODY = {
  access_token: "access-token-1",
  refresh_token: "refresh-token-1",
  expires_in: 1_209_600,
  scope: "offline_access orders.read",
  token_type: "bearer",
};

describe("Salla OAuth", () => {
  it("builds the install URL with offline access, redirect and state", () => {
    const url = new URL(
      buildSallaInstallUrl({
        clientId: "client-1",
        redirectUri: "https://app.example.com/api/integrations/salla/callback",
        state: "abc",
      }),
    );
    expect(url.origin).toBe("https://accounts.salla.sa");
    expect(url.pathname).toBe("/oauth2/auth");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("offline_access");
    expect(url.searchParams.get("state")).toBe("abc");
  });

  it("round-trips signed state and rejects tampering or expiry", () => {
    const now = 1_000_000;
    const state = createSallaState(
      { workspaceId: "org_1", userId: "user_1" },
      SECRET,
      now,
    );
    expect(verifySallaState(state, SECRET, now + 1000)).toMatchObject({
      workspaceId: "org_1",
      userId: "user_1",
    });
    expect(() => verifySallaState(state, "other-secret", now)).toThrow(
      /invalid or expired/,
    );
    expect(() => verifySallaState(state, SECRET, now + 11 * 60 * 1000)).toThrow(
      /invalid or expired/,
    );

    const [, signature] = state.split(".");
    const forged = Buffer.from(
      JSON.stringify({
        workspaceId: "org_victim",
        userId: "user_1",
        nonce: "x",
        expiresAt: now + 60_000,
      }),
    ).toString("base64url");
    expect(() =>
      verifySallaState(`${forged}.${signature}`, SECRET, now),
    ).toThrow(/invalid or expired/);
  });

  it("exchanges the code with a form post to the token endpoint", async () => {
    const { deps, calls } = mockSalla(() => ({
      status: 200,
      body: TOKEN_BODY,
    }));
    const tokens = await exchangeSallaCode(
      {
        code: "auth-code",
        redirectUri: "https://app.example.com/api/integrations/salla/callback",
        clientId: "client-1",
        clientSecret: "client-secret-1234567",
      },
      { ...deps, now: 1000 },
    );
    expect(tokens).toEqual({
      accessToken: "access-token-1",
      refreshToken: "refresh-token-1",
      expiresAt: 1000 + 1_209_600_000,
    });
    expect(calls[0]?.url.toString()).toBe(
      "https://accounts.salla.sa/oauth2/token",
    );
    const form = new URLSearchParams(String(calls[0]?.body));
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("auth-code");
  });

  it("refreshes with the refresh token and returns the new pair", async () => {
    const { deps, calls } = mockSalla(() => ({
      status: 200,
      body: {
        ...TOKEN_BODY,
        access_token: "access-2",
        refresh_token: "refresh-2",
      },
    }));
    const tokens = await refreshSallaTokens(
      {
        refreshToken: "refresh-token-1",
        clientId: "client-1",
        clientSecret: "client-secret-1234567",
      },
      deps,
    );
    expect(tokens.accessToken).toBe("access-2");
    expect(tokens.refreshToken).toBe("refresh-2");
    const form = new URLSearchParams(String(calls[0]?.body));
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe("refresh-token-1");
  });

  it("fails closed when Salla rejects a token request", async () => {
    const { deps } = mockSalla(() => ({
      status: 401,
      body: { error: "invalid_grant" },
    }));
    await expect(
      refreshSallaTokens(
        {
          refreshToken: "used",
          clientId: "client-1",
          clientSecret: "client-secret-1234567",
        },
        deps,
      ),
    ).rejects.toThrow(/HTTP 401/);
  });

  it("calls a refused grant a rejected token, and other failures a failed request", async () => {
    const refresh = (status: number, body: unknown) =>
      refreshSallaTokens(
        {
          refreshToken: "used",
          clientId: "client-1",
          clientSecret: "client-secret-1234567",
        },
        mockSalla(() => ({ status, body })).deps,
      );
    await expect(
      refresh(400, { error: "invalid_grant" }),
    ).rejects.toMatchObject({ code: "salla.token_rejected" });
    await expect(
      refresh(401, { error: "invalid_client" }),
    ).rejects.toMatchObject({ code: "salla.token_rejected" });
    await expect(refresh(503, {})).rejects.toMatchObject({
      code: "salla.token_request_failed",
    });
  });

  it("reads the merchant id from user info", async () => {
    const { deps } = mockSalla(() => ({
      status: 200,
      body: { data: { id: 1, merchant: { id: 1305146709, name: "Demo" } } },
    }));
    expect(await fetchSallaMerchantId("access-token-1", deps)).toBe(
      "1305146709",
    );
  });
});

describe("Salla order lookup", () => {
  it("returns a minimal summary when the phone matches", async () => {
    const { deps, calls } = mockSalla(() => ({
      status: 200,
      body: { data: [ORDER] },
    }));
    const order = await lookupSallaOrder(
      { accessToken: "t", orderNumber: "#279766354", phone: "0557777777" },
      deps,
    );
    expect(order).toEqual({
      referenceId: "279766354",
      status: "بإنتظار المراجعة",
      statusSlug: "under_review",
      createdAt: "2026-08-24 17:38:20.000000",
      total: 230,
      currency: "SAR",
    });
    const url = new URL(String(calls[0]?.url));
    expect(url.host).toBe("api.salla.dev");
    expect(url.searchParams.get("reference_id")).toBe("279766354");
    expect(JSON.stringify(order)).not.toContain("557777777");
  });

  it("treats a phone mismatch exactly like a missing order", async () => {
    const { deps } = mockSalla(() => ({
      status: 200,
      body: { data: [ORDER] },
    }));
    expect(
      await lookupSallaOrder(
        { accessToken: "t", orderNumber: "279766354", phone: "+966551111111" },
        deps,
      ),
    ).toBeNull();
    expect(
      await lookupSallaOrder(
        { accessToken: "t", orderNumber: "279766354", phone: "7777" },
        deps,
      ),
    ).toBeNull();
  });

  it("ignores orders whose reference id differs from the one asked", async () => {
    const { deps } = mockSalla(() => ({
      status: 200,
      body: { data: [{ ...ORDER, reference_id: 1 }] },
    }));
    expect(
      await lookupSallaOrder(
        { accessToken: "t", orderNumber: "279766354", phone: "966557777777" },
        deps,
      ),
    ).toBeNull();
  });

  it("reports a revoked token as a reconnect error", async () => {
    const { deps } = mockSalla(() => ({ status: 401, body: {} }));
    await expect(
      lookupSallaOrder(
        { accessToken: "t", orderNumber: "1", phone: "966557777777" },
        deps,
      ),
    ).rejects.toThrow(/reconnect/);
  });
});

describe("Salla webhook signature", () => {
  const webhookSecret = "webhook-secret-for-tests-only";
  const body = JSON.stringify({ event: "app.uninstalled", merchant: 1 });
  const good = createHmac("sha256", webhookSecret).update(body).digest("hex");

  it("accepts the HMAC of the raw body", () => {
    expect(verifySallaWebhookSignature(body, good, webhookSecret)).toBe(true);
    expect(
      verifySallaWebhookSignature(body, good.toUpperCase(), webhookSecret),
    ).toBe(true);
  });

  it("rejects missing, malformed or wrong signatures", () => {
    expect(verifySallaWebhookSignature(body, undefined, webhookSecret)).toBe(
      false,
    );
    expect(verifySallaWebhookSignature(body, "abc", webhookSecret)).toBe(false);
    expect(verifySallaWebhookSignature(`${body} `, good, webhookSecret)).toBe(
      false,
    );
    expect(verifySallaWebhookSignature(body, good, "other-secret")).toBe(false);
  });
});

describe("Salla vault names", () => {
  it("are integration-owned, so generic tools can never read them", () => {
    for (const name of [
      SALLA_ACCESS_TOKEN_SECRET,
      SALLA_REFRESH_TOKEN_SECRET,
      SALLA_TOKEN_EXPIRES_AT_SECRET,
      SALLA_MERCHANT_ID_SECRET,
      sallaMerchantMarker("123"),
    ]) {
      expect(isIntegrationSecretName(name)).toBe(true);
    }
  });
});
