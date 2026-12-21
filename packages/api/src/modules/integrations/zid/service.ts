import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { safeHttpRequest } from "../../core/safe-http";
import { INTEGRATION_SECRET_PREFIX } from "../../tools/secrets-vault";
import { canonicalPhone } from "../salla/events";
import { parseJson } from "../salla/service";

import type { SafeHttpDeps } from "../../core/safe-http";

// Zid OAuth 2.0, authorization code grant (https://docs.zid.sa/authorization).
// The token endpoint returns two tokens for one install: `authorization`
// (sent as `Authorization: Bearer`) and `access_token` (the store's
// manager token, sent as `X-Manager-Token`); every API call needs both.
// Both last years, but the refresh token lasts one: refreshing returns a
// new set and revokes the old refresh token, so refreshes are serialised
// per workspace by the caller.
export const ZID_OAUTH_HOST = "oauth.zid.sa";
export const ZID_API_HOST = "api.zid.sa";
const ZID_AUTHORIZE_URL = `https://${ZID_OAUTH_HOST}/oauth/authorize`;
const ZID_TOKEN_URL = `https://${ZID_OAUTH_HOST}/oauth/token`;
export const ZID_API_BASE = `https://${ZID_API_HOST}/v1`;

/**
 * Integration-owned vault rows. The `integration:` prefix fails the user
 * secret name pattern, so tools and users can never read or overwrite them.
 */
export const ZID_SECRET_PREFIX = `${INTEGRATION_SECRET_PREFIX}zid:`;
export const ZID_AUTHORIZATION_SECRET = `${ZID_SECRET_PREFIX}authorization`;
export const ZID_MANAGER_TOKEN_SECRET = `${ZID_SECRET_PREFIX}manager_token`;
export const ZID_REFRESH_TOKEN_SECRET = `${ZID_SECRET_PREFIX}refresh_token`;
export const ZID_TOKEN_EXPIRES_AT_SECRET = `${ZID_SECRET_PREFIX}expires_at`;
/** When the current refresh token was issued (epoch ms). */
export const ZID_TOKEN_ISSUED_AT_SECRET = `${ZID_SECRET_PREFIX}issued_at`;
export const ZID_STORE_ID_SECRET = `${ZID_SECRET_PREFIX}store_id`;
/**
 * Name-only marker so a webhook (which carries Zid's store id, not ours)
 * can find its workspace without decrypting every secret.
 */
export const zidStoreMarker = (storeId: string) =>
  `${ZID_SECRET_PREFIX}store:${storeId}`;

/**
 * `metadata.integration` of a knowledge source synced from the store: the
 * worker reads it from the Zid API instead of a stored file or website.
 */
export const ZID_SOURCE_INTEGRATION = "zid";

/** Refresh when the access tokens have less than this left. */
export const ZID_REFRESH_MARGIN_MS = 24 * 3600 * 1000;
/**
 * Refresh tokens last a year and expire long before the access tokens, so
 * a token set older than this is refreshed on its next use (Zid asks for
 * refreshes on a calendar, never on a 401).
 */
export const ZID_REFRESH_AFTER_MS = 300 * 24 * 3600 * 1000;

/** Username of the Basic auth Zid sends with every webhook delivery. */
export const ZID_WEBHOOK_USERNAME = "baynun";
/** Store events subscribed after a connect: they re-read the catalog. */
export const ZID_PRODUCT_EVENTS = [
  "product.update",
  "product.publish",
  "product.delete",
] as const;
/** Store events that send WhatsApp event templates (#633). */
export const ZID_ORDER_EVENTS = [
  "order.create",
  "order.status.update",
] as const;
export const ZID_UNINSTALL_EVENT = "app.market.application.uninstall";

const STATE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 262_144;

export interface ZidOAuthState {
  workspaceId: string;
  userId: string;
  nonce: string;
  expiresAt: number;
}

export interface ZidTokens {
  /** `Authorization: Bearer` token. */
  authorization: string;
  /** `X-Manager-Token`: the store's manager token. */
  managerToken: string;
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** Epoch milliseconds. */
  issuedAt: number;
}

/** What a store API call needs. */
export interface ZidCredentials {
  authorization: string;
  managerToken: string;
  storeId: string;
}

export interface ZidStoreProfile {
  id: string;
  name: string | null;
  url: string | null;
  email: string | null;
}

export interface ZidOrderSummary {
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
    authorization: z.string().min(8),
    access_token: z.string().min(8),
    refresh_token: z.string().min(8),
    expires_in: z.number().int().positive(),
  })
  .loose();

const idSchema = z.union([z.number(), z.string().min(1)]).transform(String);
const optionalText = z.string().nullable().optional().catch(null);

const profileSchema = z
  .object({
    user: z
      .object({
        store: z
          .object({
            id: idSchema,
            title: optionalText,
            name: optionalText,
            url: optionalText,
            email: optionalText,
          })
          .loose(),
      })
      .loose(),
  })
  .loose();

const ordersResponseSchema = z
  .object({
    orders: z.array(
      z
        .object({
          id: idSchema,
          order_status: z
            .object({ name: optionalText, code: optionalText })
            .loose()
            .nullable()
            .optional()
            .catch(null),
          created_at: optionalText,
          order_total: z
            .union([z.number(), z.string()])
            .nullable()
            .optional()
            .catch(null),
          currency_code: optionalText,
          customer: z
            .object({
              mobile: z
                .union([z.number(), z.string()])
                .nullable()
                .optional()
                .catch(null),
            })
            .loose()
            .nullable()
            .optional()
            .catch(null),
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

export function createZidState(
  input: { workspaceId: string; userId: string },
  secret: string,
  now: number = Date.now(),
): string {
  const state: ZidOAuthState = {
    ...input,
    nonce: randomBytes(16).toString("base64url"),
    expiresAt: now + STATE_TTL_MS,
  };
  const payload = Buffer.from(JSON.stringify(state), "utf8").toString(
    "base64url",
  );
  return `${payload}.${sign(payload, secret).toString("base64url")}`;
}

export function verifyZidState(
  rawState: string,
  secret: string,
  now: number = Date.now(),
): ZidOAuthState {
  const invalid = new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: "zid.invalid_state",
    message: "Zid OAuth state is invalid or expired",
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

export function buildZidInstallUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(ZID_AUTHORIZE_URL);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", input.state);
  return url.toString();
}

/** The `Authorization: Basic` value Zid sends with each webhook delivery. */
export function zidWebhookAuthorization(webhookSecret: string): string {
  const credentials = `${ZID_WEBHOOK_USERNAME}:${webhookSecret}`;
  return `Basic ${Buffer.from(credentials, "utf8").toString("base64")}`;
}

/**
 * Checks a webhook's `Authorization` header: Basic auth with the username
 * and password Baynun registered the store webhooks with (and the Partner
 * Dashboard sends for app events). Compared as HMACs, so the check takes
 * the same time whatever the header's length.
 */
export function verifyZidWebhookAuthorization(
  header: string | undefined,
  webhookSecret: string,
): boolean {
  if (!header) return false;
  const key = randomBytes(32);
  const digest = (value: string) =>
    createHmac("sha256", key).update(value, "utf8").digest();
  return safeEqual(
    digest(header.trim()),
    digest(zidWebhookAuthorization(webhookSecret)),
  );
}

export interface ZidClientConfig {
  clientId: string;
  clientSecret: string;
}

/** Swaps the OAuth callback code for tokens. */
export function exchangeZidCode(
  input: ZidClientConfig & { code: string; redirectUri: string },
  deps: { safeHttpDeps?: SafeHttpDeps; now?: number } = {},
): Promise<ZidTokens> {
  return requestTokens(
    {
      grant_type: "authorization_code",
      client_id: input.clientId,
      client_secret: input.clientSecret,
      redirect_uri: input.redirectUri,
      code: input.code,
    },
    deps,
  );
}

/**
 * Trades a refresh token for a new set. The old refresh token is dead after
 * this call, so the caller must store the result before anything else can
 * refresh again.
 */
export function refreshZidTokens(
  input: ZidClientConfig & { refreshToken: string; redirectUri?: string },
  deps: { safeHttpDeps?: SafeHttpDeps; now?: number } = {},
): Promise<ZidTokens> {
  return requestTokens(
    {
      grant_type: "refresh_token",
      refresh_token: input.refreshToken,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      ...(input.redirectUri ? { redirect_uri: input.redirectUri } : {}),
    },
    deps,
  );
}

async function requestTokens(
  form: Record<string, string>,
  deps: { safeHttpDeps?: SafeHttpDeps; now?: number },
): Promise<ZidTokens> {
  const response = await safeHttpRequest(
    {
      url: ZID_TOKEN_URL,
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams(form).toString(),
      requireHttps: true,
      allowedHosts: [ZID_OAUTH_HOST],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_RESPONSE_BYTES,
    },
    deps.safeHttpDeps,
  );
  // 400 or 401: Zid refused the grant (the refresh token was spent or
  // expired, or the app was uninstalled). Asking again never helps; the
  // store has to be connected again.
  if (response.status === 400 || response.status === 401) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "zid.token_rejected",
      message: `Zid refused the token request with HTTP ${response.status}`,
    });
  }
  const parsed = parseJson(response.bodyBuffer, tokenResponseSchema);
  if (response.status !== 200 || !parsed) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "zid.token_request_failed",
      message: `Zid token request failed with HTTP ${response.status}`,
    });
  }
  const now = deps.now ?? Date.now();
  return {
    authorization: parsed.authorization,
    managerToken: parsed.access_token,
    refreshToken: parsed.refresh_token,
    expiresAt: now + parsed.expires_in * 1000,
    issuedAt: now,
  };
}

/** Headers of a store API call: both tokens, and English answers. */
export function zidHeaders(
  credentials: Pick<ZidCredentials, "authorization" | "managerToken">,
  language: "ar" | "en" = "en",
): Record<string, string> {
  return {
    accept: "application/json",
    "accept-language": language,
    authorization: `Bearer ${credentials.authorization}`,
    "x-manager-token": credentials.managerToken,
  };
}

/** GET on the store API; the status and body, never following redirects. */
export function getZid(
  credentials: Pick<ZidCredentials, "authorization" | "managerToken">,
  path: string,
  options: {
    headers?: Record<string, string>;
    language?: "ar" | "en";
    timeoutMs?: number;
    maxBytes?: number;
    safeHttpDeps?: SafeHttpDeps;
  } = {},
) {
  return safeHttpRequest(
    {
      url: `${ZID_API_BASE}${path}`,
      method: "GET",
      headers: {
        ...zidHeaders(credentials, options.language),
        ...options.headers,
      },
      requireHttps: true,
      allowedHosts: [ZID_API_HOST],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: options.timeoutMs ?? REQUEST_TIMEOUT_MS,
      maxBytes: options.maxBytes ?? MAX_RESPONSE_BYTES,
    },
    options.safeHttpDeps,
  );
}

/**
 * The connected store's profile (`GET /managers/account/profile`): its id
 * routes webhooks to the workspace.
 */
export async function fetchZidStoreProfile(
  credentials: Pick<ZidCredentials, "authorization" | "managerToken">,
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<ZidStoreProfile> {
  const response = await getZid(credentials, "/managers/account/profile", {
    safeHttpDeps: deps.safeHttpDeps,
  });
  if (response.status === 401) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "zid.unauthorized",
      message: "Zid rejected the access token; reconnect the store",
    });
  }
  const parsed = parseJson(response.bodyBuffer, profileSchema);
  if (response.status !== 200 || !parsed) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "zid.remote_error",
      message: `Zid profile request failed with HTTP ${response.status}`,
    });
  }
  const { store } = parsed.user;
  return {
    id: store.id,
    name: store.title ?? store.name ?? null,
    url: store.url ?? null,
    email: store.email ?? null,
  };
}

/**
 * Registers store webhooks (product changes by default), each with the
 * Basic auth Zid sends back on delivery. One the store's list already shows
 * for our URL is not registered again, so this is safe to repeat. Returns
 * the events refused.
 */
export async function subscribeZidWebhooks(
  input: ZidCredentials & {
    targetUrl: string;
    webhookSecret: string;
    events?: readonly string[];
  },
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<string[]> {
  const refused: string[] = [];
  const subscribed = await listZidWebhookTargets(input, deps);
  for (const event of input.events ?? ZID_PRODUCT_EVENTS) {
    const target = new URL(input.targetUrl);
    // Store event payloads are the resource itself; the event and the
    // store ride on the target URL.
    target.searchParams.set("event", event);
    target.searchParams.set("store", input.storeId);
    if (subscribed.has(`${event} ${target.toString()}`)) continue;
    const response = await safeHttpRequest(
      {
        url: `${ZID_API_BASE}/managers/webhooks`,
        method: "POST",
        headers: {
          ...zidHeaders(input),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          event,
          target_url: target.toString(),
          original_id: `baynun-${event}`,
          username: ZID_WEBHOOK_USERNAME,
          password: input.webhookSecret,
        }),
        requireHttps: true,
        allowedHosts: [ZID_API_HOST],
        maxRedirects: 0,
        sameOriginOnly: true,
        timeoutMs: REQUEST_TIMEOUT_MS,
        maxBytes: MAX_RESPONSE_BYTES,
      },
      deps.safeHttpDeps,
    );
    if (response.status < 200 || response.status >= 300) refused.push(event);
  }
  return refused;
}

const webhookEntrySchema = z
  .object({ event: z.string(), target_url: z.string() })
  .loose();
// Zid wraps lists differently across endpoints: a bare array or `data`.
const webhookListSchema = z.union([
  z.array(z.unknown()),
  z
    .object({ data: z.array(z.unknown()) })
    .loose()
    .transform((b) => b.data),
]);

/**
 * The store's webhooks as `<event> <target_url>`; empty when Zid's list
 * cannot be read (every event is then registered).
 */
async function listZidWebhookTargets(
  credentials: ZidCredentials,
  deps: { safeHttpDeps?: SafeHttpDeps },
): Promise<Set<string>> {
  const response = await safeHttpRequest(
    {
      url: `${ZID_API_BASE}/managers/webhooks`,
      method: "GET",
      headers: zidHeaders(credentials),
      requireHttps: true,
      allowedHosts: [ZID_API_HOST],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_RESPONSE_BYTES,
    },
    deps.safeHttpDeps,
  );
  const list =
    response.status >= 200 && response.status < 300
      ? parseJson(response.bodyBuffer, webhookListSchema)
      : null;
  const targets = new Set<string>();
  for (const entry of list ?? []) {
    const parsed = webhookEntrySchema.safeParse(entry);
    if (parsed.success) {
      targets.add(`${parsed.data.event} ${parsed.data.target_url}`);
    }
  }
  return targets;
}

/**
 * Looks up one order by its number. The customer's phone must match the
 * order's, so a visitor cannot read other customers' orders; a mismatch is
 * reported exactly like a missing order.
 */
export async function lookupZidOrder(
  input: ZidCredentials & {
    orderNumber: string;
    phone: string;
    language?: "ar" | "en";
  },
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<ZidOrderSummary | null> {
  const orderId = input.orderNumber.trim().replace(/^#/, "");
  if (!/^\d{1,20}$/.test(orderId)) return null;
  const query = new URLSearchParams({
    order_id: orderId,
    payload_type: "simple",
  });
  const response = await getZid(
    input,
    `/managers/store/orders?${query.toString()}`,
    { language: input.language, safeHttpDeps: deps.safeHttpDeps },
  );
  if (response.status === 401) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "zid.unauthorized",
      message: "Zid rejected the access token; reconnect the store",
    });
  }
  const parsed = parseJson(response.bodyBuffer, ordersResponseSchema);
  if (response.status !== 200 || !parsed) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "zid.remote_error",
      message: `Zid order lookup failed with HTTP ${response.status}`,
    });
  }

  const given = canonicalPhone(input.phone);
  const order = parsed.orders.find((candidate) => {
    const onOrder = canonicalPhone(candidate.customer?.mobile);
    return candidate.id === orderId && given !== null && onOrder === given;
  });
  if (!order) return null;

  const total =
    order.order_total === null || order.order_total === undefined
      ? Number.NaN
      : Number(order.order_total);
  return {
    referenceId: order.id,
    status: order.order_status?.name ?? null,
    statusSlug: order.order_status?.code ?? null,
    createdAt: order.created_at ?? null,
    total: Number.isFinite(total) ? total : null,
    currency: order.currency_code ?? null,
  };
}
