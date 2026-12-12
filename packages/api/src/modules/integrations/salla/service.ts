import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { safeHttpRequest } from "../../core/safe-http";
import { INTEGRATION_SECRET_PREFIX } from "../../tools/secrets-vault";

import type { SafeHttpDeps } from "../../core/safe-http";

// Salla OAuth 2.0 "custom mode" (https://docs.salla.dev/authorization).
// Access tokens last 14 days; refresh tokens last 1 month and are single-use:
// reusing one revokes every token of the install, so refreshes are serialised
// per workspace by the caller.
export const SALLA_ACCOUNTS_HOST = "accounts.salla.sa";
export const SALLA_API_HOST = "api.salla.dev";
const SALLA_AUTHORIZE_URL = `https://${SALLA_ACCOUNTS_HOST}/oauth2/auth`;
const SALLA_TOKEN_URL = `https://${SALLA_ACCOUNTS_HOST}/oauth2/token`;
const SALLA_USER_INFO_URL = `https://${SALLA_ACCOUNTS_HOST}/oauth2/user/info`;
export const SALLA_API_BASE = `https://${SALLA_API_HOST}/admin/v2`;
// `offline_access` is what makes Salla issue a refresh token; data scopes
// (orders.read, products.read) are chosen on the app in the Salla Partners
// portal.
export const SALLA_SCOPE = "offline_access";

/**
 * Integration-owned vault rows. The `integration:` prefix fails the user
 * secret name pattern, so tools and users can never read or overwrite them.
 */
export const SALLA_SECRET_PREFIX = `${INTEGRATION_SECRET_PREFIX}salla:`;
export const SALLA_ACCESS_TOKEN_SECRET = `${SALLA_SECRET_PREFIX}access_token`;
export const SALLA_REFRESH_TOKEN_SECRET = `${SALLA_SECRET_PREFIX}refresh_token`;
export const SALLA_TOKEN_EXPIRES_AT_SECRET = `${SALLA_SECRET_PREFIX}expires_at`;
export const SALLA_MERCHANT_ID_SECRET = `${SALLA_SECRET_PREFIX}merchant_id`;
/**
 * Name-only marker so a webhook (which carries the merchant id, not ours)
 * can find its workspace without decrypting every secret.
 */
export const sallaMerchantMarker = (merchantId: string) =>
  `${SALLA_SECRET_PREFIX}merchant:${merchantId}`;

/**
 * `metadata.integration` of a knowledge source synced from the store: the
 * worker reads it from the Salla API instead of a stored file or website.
 */
export const SALLA_SOURCE_INTEGRATION = "salla";

/**
 * A product change waits this long before the store is read again, so a
 * burst of changes (a bulk edit) is read once.
 */
export const SALLA_PRODUCT_RESYNC_DELAY_MS = 2 * 60 * 1000;

/** Refresh when the access token has less than this left. */
export const SALLA_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const STATE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 262_144;
// Saudi mobile numbers have 9 digits after the country code.
const PHONE_MATCH_DIGITS = 9;

export interface SallaOAuthState {
  workspaceId: string;
  userId: string;
  nonce: string;
  expiresAt: number;
}

export interface SallaTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

export interface SallaOrderSummary {
  referenceId: string;
  status: string | null;
  statusSlug: string | null;
  createdAt: string | null;
  total: number | null;
  currency: string | null;
}

const stateSchema = z.object({
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
  nonce: z.string().min(1),
  expiresAt: z.number().int(),
});

const tokenResponseSchema = z
  .object({
    access_token: z.string().min(8),
    refresh_token: z.string().min(8),
    expires_in: z.number().int().positive(),
  })
  .loose();

const userInfoSchema = z
  .object({
    data: z
      .object({
        merchant: z.object({ id: z.union([z.number(), z.string()]) }).loose(),
      })
      .loose(),
  })
  .loose();

const ordersResponseSchema = z
  .object({
    data: z.array(
      z
        .object({
          reference_id: z.union([z.number(), z.string()]),
          status: z
            .object({
              name: z.string().nullable().optional(),
              slug: z.string().nullable().optional(),
            })
            .loose()
            .nullable()
            .optional(),
          date: z.object({ date: z.string() }).loose().nullable().optional(),
          amounts: z
            .object({
              total: z
                .object({ amount: z.number(), currency: z.string() })
                .loose()
                .nullable()
                .optional(),
            })
            .loose()
            .nullable()
            .optional(),
          customer: z
            .object({
              mobile: z.union([z.number(), z.string()]).nullable().optional(),
              mobile_code: z.string().nullable().optional(),
            })
            .loose()
            .nullable()
            .optional(),
        })
        .loose(),
    ),
  })
  .loose();

function sign(payload: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(payload, "utf8").digest();
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createSallaState(
  input: { workspaceId: string; userId: string },
  secret: string,
  now: number = Date.now(),
): string {
  const state: SallaOAuthState = {
    ...input,
    nonce: randomBytes(16).toString("base64url"),
    expiresAt: now + STATE_TTL_MS,
  };
  const payload = Buffer.from(JSON.stringify(state), "utf8").toString(
    "base64url",
  );
  return `${payload}.${sign(payload, secret).toString("base64url")}`;
}

export function verifySallaState(
  rawState: string,
  secret: string,
  now: number = Date.now(),
): SallaOAuthState {
  const invalid = new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: "salla.invalid_state",
    message: "Salla OAuth state is invalid or expired",
  });
  const [payload, signature, extra] = rawState.split(".");
  if (!payload || !signature || extra !== undefined) {
    throw invalid;
  }
  if (!safeEqual(Buffer.from(signature, "base64url"), sign(payload, secret))) {
    throw invalid;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw invalid;
  }
  const parsed = stateSchema.safeParse(decoded);
  if (!parsed.success || parsed.data.expiresAt < now) {
    throw invalid;
  }
  return parsed.data;
}

export function buildSallaInstallUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(SALLA_AUTHORIZE_URL);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", SALLA_SCOPE);
  url.searchParams.set("state", input.state);
  return url.toString();
}

/**
 * Checks `X-Salla-Signature`: hex HMAC-SHA256 of the raw request body keyed
 * with the app's webhook secret (Salla's "Signature" security strategy).
 */
export function verifySallaWebhookSignature(
  rawBody: string,
  signature: string | undefined,
  webhookSecret: string,
): boolean {
  if (!signature || !/^[a-f0-9]{64}$/i.test(signature)) {
    return false;
  }
  return safeEqual(
    Buffer.from(signature.toLowerCase(), "hex"),
    sign(rawBody, webhookSecret),
  );
}

interface SallaClientConfig {
  clientId: string;
  clientSecret: string;
}

/** Swaps the OAuth callback code for tokens. */
export function exchangeSallaCode(
  input: SallaClientConfig & { code: string; redirectUri: string },
  deps: { safeHttpDeps?: SafeHttpDeps; now?: number } = {},
): Promise<SallaTokens> {
  return requestTokens(
    {
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      scope: SALLA_SCOPE,
    },
    deps,
  );
}

/**
 * Trades a refresh token for a new pair. The old refresh token is dead after
 * this call, so the caller must store the result before anything else can
 * refresh again.
 */
export function refreshSallaTokens(
  input: SallaClientConfig & { refreshToken: string },
  deps: { safeHttpDeps?: SafeHttpDeps; now?: number } = {},
): Promise<SallaTokens> {
  return requestTokens(
    {
      grant_type: "refresh_token",
      refresh_token: input.refreshToken,
      client_id: input.clientId,
      client_secret: input.clientSecret,
    },
    deps,
  );
}

async function requestTokens(
  form: Record<string, string>,
  deps: { safeHttpDeps?: SafeHttpDeps; now?: number },
): Promise<SallaTokens> {
  const response = await safeHttpRequest(
    {
      url: SALLA_TOKEN_URL,
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams(form).toString(),
      requireHttps: true,
      allowedHosts: [SALLA_ACCOUNTS_HOST],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_RESPONSE_BYTES,
    },
    deps.safeHttpDeps,
  );
  // 400 or 401: Salla refused the grant (`invalid_grant`: the refresh token
  // was spent or revoked, or the app was removed). Asking again never helps;
  // the store has to be connected again.
  if (response.status === 400 || response.status === 401) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "salla.token_rejected",
      message: `Salla refused the token request with HTTP ${response.status}`,
    });
  }
  const parsed = parseJson(response.bodyBuffer, tokenResponseSchema);
  if (response.status !== 200 || !parsed) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "salla.token_request_failed",
      message: `Salla token request failed with HTTP ${response.status}`,
    });
  }
  return {
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token,
    expiresAt: (deps.now ?? Date.now()) + parsed.expires_in * 1000,
  };
}

/** The store's Salla merchant id, used to route webhooks to the workspace. */
export async function fetchSallaMerchantId(
  accessToken: string,
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<string> {
  const response = await safeHttpRequest(
    {
      url: SALLA_USER_INFO_URL,
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accessToken}`,
      },
      requireHttps: true,
      allowedHosts: [SALLA_ACCOUNTS_HOST],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_RESPONSE_BYTES,
    },
    deps.safeHttpDeps,
  );
  const parsed = parseJson(response.bodyBuffer, userInfoSchema);
  if (response.status !== 200 || !parsed) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "salla.remote_error",
      message: `Salla user info failed with HTTP ${response.status}`,
    });
  }
  return String(parsed.data.merchant.id);
}

/** Digits only, for comparing phone numbers written in different formats. */
export function phoneDigits(raw: string): string {
  return raw.replace(/\D/g, "");
}

function phonesMatch(given: string, onOrder: string): boolean {
  const a = phoneDigits(given);
  const b = phoneDigits(onOrder);
  if (a.length < PHONE_MATCH_DIGITS || b.length < PHONE_MATCH_DIGITS) {
    return false;
  }
  return a.slice(-PHONE_MATCH_DIGITS) === b.slice(-PHONE_MATCH_DIGITS);
}

/**
 * Looks up one order by its reference number. The customer's phone must
 * match the order's, so a visitor cannot read other customers' orders; a
 * mismatch is reported exactly like a missing order.
 */
export async function lookupSallaOrder(
  input: { accessToken: string; orderNumber: string; phone: string },
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<SallaOrderSummary | null> {
  const referenceId = input.orderNumber.trim().replace(/^#/, "");
  const url = new URL(`${SALLA_API_BASE}/orders`);
  url.searchParams.set("reference_id", referenceId);

  const response = await safeHttpRequest(
    {
      url: url.toString(),
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${input.accessToken}`,
      },
      requireHttps: true,
      allowedHosts: [SALLA_API_HOST],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_RESPONSE_BYTES,
    },
    deps.safeHttpDeps,
  );
  if (response.status === 401) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "salla.unauthorized",
      message: "Salla rejected the access token; reconnect the store",
    });
  }
  const parsed = parseJson(response.bodyBuffer, ordersResponseSchema);
  if (response.status !== 200 || !parsed) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "salla.remote_error",
      message: `Salla order lookup failed with HTTP ${response.status}`,
    });
  }

  const order = parsed.data.find((candidate) => {
    const mobile = candidate.customer?.mobile;
    return (
      String(candidate.reference_id) === referenceId &&
      mobile !== null &&
      mobile !== undefined &&
      phonesMatch(
        input.phone,
        `${candidate.customer?.mobile_code ?? ""}${mobile}`,
      )
    );
  });
  if (!order) {
    return null;
  }

  return {
    referenceId: String(order.reference_id),
    status: order.status?.name ?? null,
    statusSlug: order.status?.slug ?? null,
    createdAt: order.date?.date ?? null,
    total: order.amounts?.total?.amount ?? null,
    currency: order.amounts?.total?.currency ?? null,
  };
}

/** The body parsed with `schema`, or null when it is not that JSON. */
export function parseJson<T extends z.ZodType>(
  body: Buffer,
  schema: T,
): z.infer<T> | null {
  try {
    const result = schema.safeParse(JSON.parse(body.toString("utf8")));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
