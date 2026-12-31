/**
 * OAuth adapters for Gmail and Outlook mailboxes (issue #523). Every call
 * goes through an injected `fetch`, so tests serve fixtures and never reach
 * Google or Microsoft. Errors carry a code, never a token.
 */
import * as z from "zod";

import { MailboxProvider } from "./config";

import type { MailboxOAuthClient } from "./config";

export type MailboxFetch = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export interface MailboxTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  scope: string;
}

export interface MailboxAdapter {
  provider: MailboxProvider;
  buildAuthorizeUrl(input: {
    state: string;
    codeChallenge: string;
    redirectUri: string;
  }): string;
  exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<MailboxTokens>;
  /** Keeps `refreshToken` when the provider does not rotate it. */
  refresh(refreshToken: string): Promise<MailboxTokens>;
  /**
   * The connected account: its address (lowercase, display and Gmail push
   * routing) and an id its owner cannot change, which keys the mailbox.
   */
  fetchAccount(accessToken: string): Promise<MailboxAccount>;
  /** Best effort: ends the grant (Google). Microsoft has no such call. */
  revoke(refreshToken: string): Promise<void>;
}

export interface MailboxAccount {
  email: string;
  /**
   * Gmail: the address (Google-issued, verified). Outlook: the Graph user
   * id; `mail` and the UPN are set by the account's tenant admin, so they
   * could claim any address and must never key a mailbox.
   */
  accountId: string;
}

export type MailboxProviderErrorCode =
  | "invalid_grant"
  | "no_refresh_token"
  | "missing_scope"
  | "bad_response"
  | "http_error"
  /** A reply that failed before its email was handed over. */
  | "not_sent"
  /** A reply to an address that cannot be written into an email. */
  | "bad_recipient";

export interface MailboxProviderError extends Error {
  name: "MailboxProviderError";
  code: MailboxProviderErrorCode;
  status: number | null;
}

export function mailboxProviderError(
  code: MailboxProviderErrorCode,
  status: number | null = null,
): MailboxProviderError {
  return Object.assign(new Error(`Mailbox provider error: ${code}`), {
    name: "MailboxProviderError" as const,
    code,
    status,
  });
}

export function isMailboxProviderError(
  error: unknown,
): error is MailboxProviderError {
  return error instanceof Error && error.name === "MailboxProviderError";
}

const REQUEST_TIMEOUT_MS = 10_000;

const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
const OUTLOOK_SCOPES = [
  "offline_access",
  "User.Read",
  "Mail.ReadWrite",
  "Mail.Send",
];

interface ProviderSpec {
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
  /** Scopes the grant must include (Google lets users untick them). */
  requiredScopes: string[];
  extraAuthorizeParams: Record<string, string>;
  profileUrl: string;
  profileAccount: (body: unknown) => MailboxAccount | null;
  /** Microsoft requires `scope` on refresh; Google ignores it. */
  scopeOnRefresh: boolean;
}

const gmailProfileSchema = z.object({ emailAddress: z.string().email() });
const graphMeSchema = z.object({
  id: z.string().min(1).max(128),
  mail: z.string().email().nullish(),
  userPrincipalName: z.string().email().nullish(),
});

function specFor(client: MailboxOAuthClient): ProviderSpec {
  if (client.provider === MailboxProvider.GMAIL) {
    return {
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scopes: [GMAIL_SCOPE],
      requiredScopes: [GMAIL_SCOPE],
      // A refresh token is only issued on offline access with consent.
      extraAuthorizeParams: {
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "false",
      },
      profileUrl: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
      profileAccount: (body) => {
        const parsed = gmailProfileSchema.safeParse(body);
        if (!parsed.success) return null;
        const email = parsed.data.emailAddress.trim().toLowerCase();
        return { email, accountId: email };
      },
      scopeOnRefresh: false,
    };
  }
  const tenant = encodeURIComponent(client.tenant ?? "common");
  return {
    authorizeUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    tokenUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    scopes: OUTLOOK_SCOPES,
    requiredScopes: ["Mail.ReadWrite", "Mail.Send"],
    extraAuthorizeParams: { response_mode: "query", prompt: "select_account" },
    profileUrl:
      "https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName",
    profileAccount: (body) => {
      const parsed = graphMeSchema.safeParse(body);
      if (!parsed.success) return null;
      const email = parsed.data.mail ?? parsed.data.userPrincipalName;
      if (!email) return null;
      return {
        email: email.trim().toLowerCase(),
        accountId: parsed.data.id.toLowerCase(),
      };
    },
    scopeOnRefresh: true,
  };
}

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.coerce.number().int().positive(),
  scope: z.string().optional(),
});

const tokenErrorSchema = z.object({ error: z.string() });

function grantedScopes(scope: string): Set<string> {
  // Microsoft may return scopes as full resource URLs.
  return new Set(
    scope
      .split(/\s+/)
      .filter(Boolean)
      .map((s) => s.replace(/^https:\/\/graph\.microsoft\.com\//i, "")),
  );
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function createMailboxAdapter(
  client: MailboxOAuthClient,
  fetchImpl: MailboxFetch = (url, init) => fetch(url, init),
  now: () => number = Date.now,
): MailboxAdapter {
  const spec = specFor(client);

  async function request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetchImpl(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw mailboxProviderError("http_error");
    }
  }

  async function tokenRequest(
    params: Record<string, string>,
    previousRefreshToken: string | null,
  ): Promise<MailboxTokens> {
    const response = await request(spec.tokenUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        client_id: client.clientId,
        client_secret: client.clientSecret,
        ...params,
      }).toString(),
    });
    const body = await readJson(response);
    if (!response.ok) {
      const error = tokenErrorSchema.safeParse(body);
      throw mailboxProviderError(
        error.success && error.data.error === "invalid_grant"
          ? "invalid_grant"
          : "http_error",
        response.status,
      );
    }
    const parsed = tokenResponseSchema.safeParse(body);
    if (!parsed.success) throw mailboxProviderError("bad_response");
    const refreshToken =
      parsed.data.refresh_token ?? previousRefreshToken ?? null;
    if (!refreshToken) throw mailboxProviderError("no_refresh_token");
    const scope = parsed.data.scope ?? spec.scopes.join(" ");
    const granted = grantedScopes(scope);
    if (!spec.requiredScopes.every((s) => granted.has(s))) {
      throw mailboxProviderError("missing_scope");
    }
    return {
      accessToken: parsed.data.access_token,
      refreshToken,
      expiresAt: new Date(now() + parsed.data.expires_in * 1000),
      scope,
    };
  }

  return {
    provider: client.provider,
    buildAuthorizeUrl({ state, codeChallenge, redirectUri }) {
      const url = new URL(spec.authorizeUrl);
      url.searchParams.set("client_id", client.clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", spec.scopes.join(" "));
      url.searchParams.set("state", state);
      url.searchParams.set("code_challenge", codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      for (const [key, value] of Object.entries(spec.extraAuthorizeParams)) {
        url.searchParams.set(key, value);
      }
      return url.toString();
    },
    exchangeCode({ code, codeVerifier, redirectUri }) {
      return tokenRequest(
        {
          grant_type: "authorization_code",
          code,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri,
        },
        null,
      );
    },
    refresh(refreshToken) {
      return tokenRequest(
        {
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          ...(spec.scopeOnRefresh ? { scope: spec.scopes.join(" ") } : {}),
        },
        refreshToken,
      );
    },
    async revoke(refreshToken) {
      if (client.provider !== MailboxProvider.GMAIL) return;
      const response = await request("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: refreshToken }).toString(),
      });
      if (!response.ok) {
        throw mailboxProviderError("http_error", response.status);
      }
    },
    async fetchAccount(accessToken) {
      const response = await request(spec.profileUrl, {
        method: "GET",
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
        },
      });
      if (!response.ok) {
        throw mailboxProviderError("http_error", response.status);
      }
      const account = spec.profileAccount(await readJson(response));
      if (!account) throw mailboxProviderError("bad_response");
      return account;
    },
  };
}
