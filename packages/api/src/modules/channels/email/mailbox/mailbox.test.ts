/**
 * Issue #523: Gmail and Outlook mailboxes connected with OAuth. Provider
 * calls go through a fake `fetch` serving fixtures: nothing here reaches
 * Google or Microsoft.
 */
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  createMailboxOAuthState,
  mailboxOAuthNonceMatches,
  pkceChallenge,
  pkceVerifier,
  verifyMailboxOAuthState,
} from "./config";
import { createMailboxAdapter, isMailboxProviderError } from "./providers";
import {
  graphValidationToken,
  hashGraphClientState,
  parseGmailPushNotification,
  parseGraphNotifications,
  createGoogleKeyResolver,
  verifyGmailPushToken,
  verifyGraphClientState,
} from "./push-auth";
import {
  decryptMailboxTokens,
  encryptMailboxTokens,
  ensureFreshMailboxTokens,
} from "./tokens";

import type { MailboxOAuthClient } from "./config";
import type { MailboxFetch } from "./providers";

const NOW = 1_800_000_000_000;
const SECRET = "state-secret-for-tests-0123456789abcdef";
const REDIRECT =
  "https://app.example.com/api/channels/email/mailbox/oauth/callback";

const GMAIL: MailboxOAuthClient = {
  provider: "gmail",
  clientId: "gmail-client",
  clientSecret: "gmail-secret",
};
const OUTLOOK: MailboxOAuthClient = {
  provider: "outlook",
  clientId: "outlook-client",
  clientSecret: "outlook-secret",
  tenant: "common",
};

interface FakeCall {
  url: string;
  init: RequestInit;
}

/** A `fetch` that answers from fixtures keyed by URL prefix. */
function fakeFetch(
  routes: Record<string, { status?: number; body: unknown }>,
): { fetch: MailboxFetch; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const fetch: MailboxFetch = async (url, init) => {
    calls.push({ url, init });
    const key = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    if (!key) throw new Error(`unexpected request to ${url}`);
    const route = routes[key];
    return new Response(JSON.stringify(route?.body), {
      status: route?.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch, calls };
}

/** The form a fake call posted (token requests are URL-encoded strings). */
function formBody(call: FakeCall | undefined): string {
  const body = call?.init.body;
  return typeof body === "string" ? body : "";
}

const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GMAIL_PROFILE = "https://gmail.googleapis.com/gmail/v1/users/me/profile";
const MS_TOKEN = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const GRAPH_ME = "https://graph.microsoft.com/v1.0/me";

const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";

describe("mailbox OAuth state", () => {
  const input = {
    workspaceId: "ws_1",
    userId: "user_1",
    agentId: "agent_1",
    provider: "gmail" as const,
  };

  it("round-trips a signed state and binds its nonce", () => {
    const { state, nonce } = createMailboxOAuthState(input, SECRET, NOW);
    const verified = verifyMailboxOAuthState(state, SECRET, NOW + 1000);
    expect(verified).toMatchObject(input);
    expect(verified && mailboxOAuthNonceMatches(verified, nonce)).toBe(true);
    expect(verified && mailboxOAuthNonceMatches(verified, "x".repeat(22))).toBe(
      false,
    );
    expect(verified && mailboxOAuthNonceMatches(verified, undefined)).toBe(
      false,
    );
  });

  it("refuses forged, tampered and expired states", () => {
    const { state } = createMailboxOAuthState(input, SECRET, NOW);
    expect(verifyMailboxOAuthState(state, "other-secret-0123456789", NOW)).toBe(
      null,
    );
    const [payload, signature] = state.split(".");
    const forged = Buffer.from(
      JSON.stringify({
        ...input,
        workspaceId: "ws_2",
        nonce: "n".repeat(22),
        expiresAt: NOW + 60_000,
      }),
    ).toString("base64url");
    expect(verifyMailboxOAuthState(`${forged}.${signature}`, SECRET, NOW)).toBe(
      null,
    );
    expect(verifyMailboxOAuthState(`${payload}`, SECRET, NOW)).toBe(null);
    expect(verifyMailboxOAuthState(state, SECRET, NOW + 11 * 60_000)).toBe(
      null,
    );
  });

  it("derives a stable PKCE verifier and S256 challenge from the nonce", () => {
    const verifier = pkceVerifier("nonce-0123456789abcdef", SECRET);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(pkceVerifier("nonce-0123456789abcdef", SECRET)).toBe(verifier);
    expect(pkceVerifier("nonce-other-456789abcdef", SECRET)).not.toBe(verifier);
    expect(pkceChallenge(verifier)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("Gmail adapter", () => {
  it("builds Google's consent URL with offline access and PKCE", () => {
    const adapter = createMailboxAdapter(GMAIL, fakeFetch({}).fetch);
    const url = new URL(
      adapter.buildAuthorizeUrl({
        state: "s",
        codeChallenge: "c".repeat(43),
        redirectUri: REDIRECT,
      }),
    );
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe("gmail-client");
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toContain(GMAIL_SCOPE);
  });

  it("exchanges a code for tokens and reads the mailbox address", async () => {
    const { fetch, calls } = fakeFetch({
      [GOOGLE_TOKEN]: {
        body: {
          access_token: "ya29.access",
          refresh_token: "1//refresh",
          expires_in: 3599,
          scope: GMAIL_SCOPE,
          token_type: "Bearer",
        },
      },
      [GMAIL_PROFILE]: { body: { emailAddress: "Support@Shop.example" } },
    });
    const adapter = createMailboxAdapter(GMAIL, fetch, () => NOW);
    const tokens = await adapter.exchangeCode({
      code: "auth-code",
      codeVerifier: "v".repeat(43),
      redirectUri: REDIRECT,
    });
    expect(tokens).toEqual({
      accessToken: "ya29.access",
      refreshToken: "1//refresh",
      expiresAt: new Date(NOW + 3599 * 1000),
      scope: GMAIL_SCOPE,
    });
    const form = new URLSearchParams(formBody(calls[0]));
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code_verifier")).toBe("v".repeat(43));
    expect(form.get("client_secret")).toBe("gmail-secret");

    expect(await adapter.fetchAccount("ya29.access")).toEqual({
      email: "support@shop.example",
      accountId: "support@shop.example",
    });
    expect(new Headers(calls[1]?.init.headers).get("authorization")).toBe(
      "Bearer ya29.access",
    );
  });

  it("refuses a grant without a refresh token or the mail scope", async () => {
    const noRefresh = createMailboxAdapter(
      GMAIL,
      fakeFetch({
        [GOOGLE_TOKEN]: {
          body: { access_token: "a", expires_in: 60, scope: GMAIL_SCOPE },
        },
      }).fetch,
    );
    await expect(
      noRefresh.exchangeCode({
        code: "c",
        codeVerifier: "v",
        redirectUri: REDIRECT,
      }),
    ).rejects.toMatchObject({ code: "no_refresh_token" });

    const narrowed = createMailboxAdapter(
      GMAIL,
      fakeFetch({
        [GOOGLE_TOKEN]: {
          body: {
            access_token: "a",
            refresh_token: "r",
            expires_in: 60,
            scope: "openid",
          },
        },
      }).fetch,
    );
    await expect(
      narrowed.exchangeCode({
        code: "c",
        codeVerifier: "v",
        redirectUri: REDIRECT,
      }),
    ).rejects.toMatchObject({ code: "missing_scope" });
  });

  it("maps a revoked refresh token to invalid_grant", async () => {
    const adapter = createMailboxAdapter(
      GMAIL,
      fakeFetch({
        [GOOGLE_TOKEN]: { status: 400, body: { error: "invalid_grant" } },
      }).fetch,
    );
    const error = await adapter.refresh("1//refresh").catch((e: unknown) => e);
    expect(isMailboxProviderError(error)).toBe(true);
    expect(error).toMatchObject({ code: "invalid_grant" });
    // The provider's message never carries the token.
    expect((error as Error).message).not.toContain("1//refresh");
  });
});

describe("Outlook adapter", () => {
  it("builds Microsoft's consent URL for the tenant with offline access", () => {
    const adapter = createMailboxAdapter(OUTLOOK, fakeFetch({}).fetch);
    const url = new URL(
      adapter.buildAuthorizeUrl({
        state: "s",
        codeChallenge: "c".repeat(43),
        redirectUri: REDIRECT,
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    );
    expect(url.searchParams.get("scope")).toContain("offline_access");
    expect(url.searchParams.get("scope")).toContain("Mail.Send");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("exchanges, refreshes (keeping a rotated token) and reads /me", async () => {
    const scope = "Mail.ReadWrite Mail.Send User.Read offline_access";
    const { fetch, calls } = fakeFetch({
      [MS_TOKEN]: {
        body: {
          access_token: "eyJ.access",
          refresh_token: "M.rotated",
          expires_in: 3600,
          scope,
          token_type: "Bearer",
        },
      },
      [GRAPH_ME]: {
        body: {
          id: "00000000-AAAA-BBBB-CCCC-000000000001",
          mail: null,
          userPrincipalName: "Help@Contoso.example",
        },
      },
    });
    const adapter = createMailboxAdapter(OUTLOOK, fetch, () => NOW);
    const refreshed = await adapter.refresh("M.old");
    expect(refreshed.refreshToken).toBe("M.rotated");
    expect(new URLSearchParams(formBody(calls[0])).get("grant_type")).toBe(
      "refresh_token",
    );
    // Keyed by the immutable Graph id, never the admin-set mail / UPN.
    expect(await adapter.fetchAccount("eyJ.access")).toEqual({
      email: "help@contoso.example",
      accountId: "00000000-aaaa-bbbb-cccc-000000000001",
    });
    // Microsoft requires the scopes on a refresh.
    expect(new URLSearchParams(formBody(calls[0])).get("scope")).toContain(
      "Mail.Send",
    );
  });

  it("keeps the old refresh token when a refresh does not rotate it", async () => {
    const adapter = createMailboxAdapter(
      OUTLOOK,
      fakeFetch({
        [MS_TOKEN]: {
          body: {
            access_token: "new",
            expires_in: 3600,
            scope: "Mail.ReadWrite Mail.Send User.Read offline_access",
          },
        },
      }).fetch,
      () => NOW,
    );
    expect((await adapter.refresh("M.old")).refreshToken).toBe("M.old");
  });
});

describe("mailbox token storage", () => {
  const row = {
    id: "mbx_1",
    workspaceId: "ws_1",
    tokensEncrypted: "",
    accessTokenExpiresAt: new Date(NOW + 30 * 60_000),
  };

  it("stores tokens only as an envelope bound to the workspace and mailbox", () => {
    const envelope = encryptMailboxTokens("ws_1", "mbx_1", {
      accessToken: "ya29.secret-access",
      refreshToken: "1//secret-refresh",
    });
    expect(envelope).not.toContain("secret");
    expect(decryptMailboxTokens({ ...row, tokensEncrypted: envelope })).toEqual(
      {
        accessToken: "ya29.secret-access",
        refreshToken: "1//secret-refresh",
      },
    );
    // Moved to another workspace or mailbox: it does not decrypt.
    expect(
      decryptMailboxTokens({
        ...row,
        workspaceId: "ws_2",
        tokensEncrypted: envelope,
      }),
    ).toBe(null);
    expect(
      decryptMailboxTokens({ ...row, id: "mbx_2", tokensEncrypted: envelope }),
    ).toBe(null);
  });

  it("refreshes only an access token about to expire", async () => {
    const tokensEncrypted = encryptMailboxTokens("ws_1", "mbx_1", {
      accessToken: "old-access",
      refreshToken: "1//refresh",
    });
    const { fetch, calls } = fakeFetch({
      [GOOGLE_TOKEN]: {
        body: {
          access_token: "new-access",
          expires_in: 3600,
          scope: GMAIL_SCOPE,
        },
      },
    });
    const adapter = createMailboxAdapter(GMAIL, fetch, () => NOW);

    const fresh = await ensureFreshMailboxTokens(
      { ...row, tokensEncrypted },
      adapter,
      NOW,
    );
    expect(fresh).toEqual({ accessToken: "old-access", updated: null });
    expect(calls).toHaveLength(0);

    const stale = await ensureFreshMailboxTokens(
      { ...row, tokensEncrypted, accessTokenExpiresAt: new Date(NOW + 30_000) },
      adapter,
      NOW,
    );
    expect(stale.accessToken).toBe("new-access");
    expect(stale.updated?.accessTokenExpiresAt).toEqual(
      new Date(NOW + 3600 * 1000),
    );
    expect(
      decryptMailboxTokens({
        ...row,
        tokensEncrypted: stale.updated?.tokensEncrypted ?? "",
      }),
    ).toEqual({ accessToken: "new-access", refreshToken: "1//refresh" });
  });
});

function encodeSegment(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

describe("Gmail push verification", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwk = {
    ...publicKey.export({ format: "jwk" }),
    kid: "key-1",
    alg: "RS256",
  };
  const options = {
    audience: "https://app.example.com/api/channels/email/mailbox/push/gmail",
    serviceAccountEmail: "gmail-push@project.iam.gserviceaccount.com",
    resolveKey: async (kid: string) => (kid === "key-1" ? jwk : null),
  };

  function jwt(
    claims: Record<string, unknown>,
    header: Record<string, unknown> = {
      alg: "RS256",
      kid: "key-1",
      typ: "JWT",
    },
  ): string {
    const input = `${encodeSegment(header)}.${encodeSegment(claims)}`;
    const signature = sign("RSA-SHA256", Buffer.from(input), privateKey);
    return `${input}.${signature.toString("base64url")}`;
  }

  const valid = {
    iss: "https://accounts.google.com",
    aud: options.audience,
    email: options.serviceAccountEmail,
    email_verified: true,
    iat: NOW / 1000 - 10,
    exp: NOW / 1000 + 3000,
  };

  it("accepts Pub/Sub's OIDC token for the configured audience and account", async () => {
    expect(
      await verifyGmailPushToken(`Bearer ${jwt(valid)}`, options, NOW),
    ).toBe(true);
  });

  it.each([
    ["no header", undefined],
    ["not bearer", `Basic ${jwt(valid)}`],
    [
      "wrong audience",
      `Bearer ${jwt({ ...valid, aud: "https://evil.example" })}`,
    ],
    ["wrong account", `Bearer ${jwt({ ...valid, email: "x@evil.example" })}`],
    ["unverified email", `Bearer ${jwt({ ...valid, email_verified: false })}`],
    [
      "wrong issuer",
      `Bearer ${jwt({ ...valid, iss: "https://evil.example" })}`,
    ],
    ["expired", `Bearer ${jwt({ ...valid, exp: NOW / 1000 - 400 })}`],
    ["unknown key", `Bearer ${jwt(valid, { alg: "RS256", kid: "key-2" })}`],
    ["alg none", `Bearer ${jwt(valid, { alg: "none", kid: "key-1" })}`],
    [
      "tampered",
      `Bearer ${jwt(valid).replace(/\.[^.]+\./, `.${Buffer.from(JSON.stringify({ ...valid, email: "x@evil.example" })).toString("base64url")}.`)}`,
    ],
  ])("refuses %s", async (_label, header) => {
    expect(await verifyGmailPushToken(header, options, NOW)).toBe(false);
  });

  it("refetches Google's keys for an unknown kid at most once a minute", async () => {
    let clock = NOW;
    const { fetch, calls } = fakeFetch({
      "https://www.googleapis.com/oauth2/v3/certs": { body: { keys: [jwk] } },
    });
    const resolve = createGoogleKeyResolver(fetch, () => clock);
    expect(await resolve("key-1")).toMatchObject({ kid: "key-1" });
    // A flood of random kids: no further requests inside the interval.
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => resolve(`forged-${i}`)),
    );
    expect(await resolve("key-1")).toMatchObject({ kid: "key-1" });
    expect(calls).toHaveLength(1);
    clock += 61_000;
    expect(await resolve("forged-x")).toBe(null);
    expect(calls).toHaveLength(2);
  });

  it("throttles refetches while Google's certs endpoint is failing", async () => {
    let clock = NOW;
    const { fetch, calls } = fakeFetch({
      "https://www.googleapis.com/oauth2/v3/certs": { status: 503, body: {} },
    });
    const resolve = createGoogleKeyResolver(fetch, () => clock);
    expect(await resolve("key-1")).toBe(null);
    for (let i = 0; i < 5; i += 1) expect(await resolve("key-1")).toBe(null);
    expect(calls).toHaveLength(1);
    clock += 61_000;
    await resolve("key-1");
    expect(calls).toHaveLength(2);
  });

  it("parses the mailbox and history id from the Pub/Sub envelope", () => {
    const data = Buffer.from(
      JSON.stringify({ emailAddress: "Support@Shop.example", historyId: 9876 }),
    ).toString("base64");
    expect(
      parseGmailPushNotification({
        message: { data, messageId: "1" },
        subscription: "s",
      }),
    ).toEqual({ emailAddress: "support@shop.example", historyId: "9876" });
    expect(parseGmailPushNotification({ message: { data: "!!" } })).toBe(null);
    expect(parseGmailPushNotification({})).toBe(null);
  });
});

describe("Microsoft Graph push verification", () => {
  it("echoes only a well-formed validation token", () => {
    expect(graphValidationToken("Validation: Token-123_abc")).toBe(
      "Validation: Token-123_abc",
    );
    expect(graphValidationToken("<script>")).toBe(null);
    expect(graphValidationToken(undefined)).toBe(null);
    expect(graphValidationToken("x".repeat(2000))).toBe(null);
  });

  it("checks each notification's clientState against the stored hash", () => {
    const stored = hashGraphClientState("client-state-secret-0123456789");
    expect(
      verifyGraphClientState("client-state-secret-0123456789", stored),
    ).toBe(true);
    expect(verifyGraphClientState("guess", stored)).toBe(false);
    expect(verifyGraphClientState(undefined, stored)).toBe(false);
    expect(verifyGraphClientState("anything", null)).toBe(false);
  });

  it("parses notifications and drops malformed ones", () => {
    expect(
      parseGraphNotifications({
        value: [
          {
            subscriptionId: "sub-1",
            clientState: "cs",
            changeType: "created",
            resource: "Users/u1/Messages/m1",
            resourceData: { id: "m1" },
          },
          { subscriptionId: 42 },
        ],
      }),
    ).toEqual([
      {
        subscriptionId: "sub-1",
        clientState: "cs",
        changeType: "created",
        messageId: "m1",
      },
    ]);
    expect(parseGraphNotifications("nope")).toEqual([]);
  });
});
