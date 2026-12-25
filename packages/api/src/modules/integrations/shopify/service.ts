import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { safeHttpRequest } from "../../core/safe-http";
import { INTEGRATION_SECRET_PREFIX } from "../../tools/secrets-vault";

import type { SafeHttpDeps } from "../../core/safe-http";

export const SHOPIFY_API_VERSION = "2025-07";
// `read_orders` only returns the last 60 days of orders. `read_all_orders`
// needs Shopify's approval for the app first, so it is not requested here.
export const SHOPIFY_SCOPES = ["read_orders"] as const;
// Reserved vault names: the secrets router cannot create, rotate, delete or
// reference them, so owner secrets are never overwritten and the raw token
// cannot be sent to other hosts through http_action tools.
export const SHOPIFY_ACCESS_TOKEN_SECRET = `${INTEGRATION_SECRET_PREFIX}shopify:access_token`;
export const SHOPIFY_SHOP_DOMAIN_SECRET = `${INTEGRATION_SECRET_PREFIX}shopify:shop_domain`;

const SHOP_DOMAIN_REGEX = /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/;
const STATE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 262_144;

export interface ShopifyOAuthState {
  workspaceId: string;
  userId: string;
  shop: string;
  nonce: string;
  expiresAt: number;
}

export interface ShopifyOrderSummary {
  orderNumber: string;
  createdAt: string;
  financialStatus: string | null;
  fulfillmentStatus: string | null;
  totalPrice: string;
  currency: string;
  cancelledAt: string | null;
  trackingNumbers: string[];
  trackingUrls: string[];
}

const stateSchema = z.object({
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
  shop: z.string().regex(SHOP_DOMAIN_REGEX),
  nonce: z.string().min(1),
  expiresAt: z.number().int(),
});

const accessTokenResponseSchema = z
  .object({ access_token: z.string().min(8), scope: z.string().optional() })
  .loose();

const ordersResponseSchema = z.object({
  orders: z.array(
    z
      .object({
        name: z.string(),
        email: z.string().nullable().optional(),
        created_at: z.string(),
        financial_status: z.string().nullable().optional(),
        fulfillment_status: z.string().nullable().optional(),
        total_price: z.string(),
        currency: z.string(),
        cancelled_at: z.string().nullable().optional(),
        fulfillments: z
          .array(
            z
              .object({
                tracking_numbers: z.array(z.string()).optional(),
                tracking_urls: z.array(z.string()).optional(),
              })
              .loose(),
          )
          .optional(),
      })
      .loose(),
  ),
});

function invalidShop(message: string): HttpException {
  return new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: "shopify.invalid_request",
    message,
  });
}

export function normalizeShopDomain(rawShop: string): string {
  const shop = rawShop
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, "")
    .replace(/\/+$/, "");
  if (!SHOP_DOMAIN_REGEX.test(shop)) {
    throw invalidShop(
      'Shop must be a "<store>.myshopify.com" domain without path or port',
    );
  }
  return shop;
}

/**
 * Signs our OAuth state. Shopify signs webhooks with the same client secret,
 * so the purpose is part of what is signed: a state is never a webhook.
 */
function signState(payload: string, secret: string): Buffer {
  return createHmac("sha256", secret)
    .update(`shopify-oauth-state:${payload}`, "utf8")
    .digest();
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createShopifyState(
  input: { workspaceId: string; userId: string; shop: string },
  secret: string,
  now: number = Date.now(),
): string {
  const state: ShopifyOAuthState = {
    ...input,
    nonce: randomBytes(16).toString("base64url"),
    expiresAt: now + STATE_TTL_MS,
  };
  const payload = Buffer.from(JSON.stringify(state), "utf8").toString(
    "base64url",
  );
  return `${payload}.${signState(payload, secret).toString("base64url")}`;
}

export function verifyShopifyState(
  rawState: string,
  secret: string,
  now: number = Date.now(),
): ShopifyOAuthState {
  const invalid = new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: "shopify.invalid_state",
    message: "Shopify OAuth state is invalid or expired",
  });
  const [payload, signature, extra] = rawState.split(".");
  if (!payload || !signature || extra !== undefined) {
    throw invalid;
  }
  if (
    !safeEqual(Buffer.from(signature, "base64url"), signState(payload, secret))
  ) {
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

export function buildShopifyInstallUrl(input: {
  shop: string;
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(`https://${normalizeShopDomain(input.shop)}`);
  url.pathname = "/admin/oauth/authorize";
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("scope", SHOPIFY_SCOPES.join(","));
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  return url.toString();
}

/**
 * Verifies the `hmac` Shopify adds to the OAuth callback: hex HMAC-SHA256 of
 * the remaining query params, sorted and joined as `k=v&k=v`.
 */
export function verifyShopifyCallbackHmac(
  query: Record<string, string>,
  clientSecret: string,
): boolean {
  const { hmac, ...rest } = query;
  if (!hmac || !/^[a-f0-9]{64}$/i.test(hmac)) {
    return false;
  }
  const message = Object.keys(rest)
    .sort()
    .map((key) => `${key}=${rest[key]}`)
    .join("&");
  const expected = createHmac("sha256", clientSecret)
    .update(message, "utf8")
    .digest();
  return safeEqual(Buffer.from(hmac.toLowerCase(), "hex"), expected);
}

/**
 * Verifies `X-Shopify-Hmac-Sha256` on a webhook: base64 HMAC-SHA256 of the raw
 * request body with the app's client secret, compared in constant time.
 */
export function verifyShopifyWebhookHmac(
  rawBody: Buffer,
  header: string | null | undefined,
  clientSecret: string,
): boolean {
  if (!header || !/^[A-Za-z0-9+/]{43}=$/.test(header)) {
    return false;
  }
  const expected = createHmac("sha256", clientSecret).update(rawBody).digest();
  return safeEqual(Buffer.from(header, "base64"), expected);
}

export async function exchangeShopifyCode(
  input: { shop: string; code: string; clientId: string; clientSecret: string },
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<string> {
  const shop = normalizeShopDomain(input.shop);
  const response = await safeHttpRequest(
    {
      url: `https://${shop}/admin/oauth/access_token`,
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        client_id: input.clientId,
        client_secret: input.clientSecret,
        code: input.code,
      }),
      requireHttps: true,
      allowedHosts: [shop],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_RESPONSE_BYTES,
    },
    deps.safeHttpDeps,
  );

  const parsed = parseJson(response.bodyBuffer, accessTokenResponseSchema);
  if (response.status !== 200 || !parsed) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "shopify.token_exchange_failed",
      message: `Shopify token exchange failed with HTTP ${response.status}`,
    });
  }
  return parsed.access_token;
}

/**
 * Looks up one order by its number. The email is required and must match the
 * order's email, so a caller cannot enumerate other customers' orders.
 */
export async function lookupShopifyOrder(
  input: {
    shop: string;
    accessToken: string;
    orderNumber: string;
    email: string;
  },
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<ShopifyOrderSummary | null> {
  const shop = normalizeShopDomain(input.shop);
  const wantedEmail = input.email.trim().toLowerCase();
  if (!wantedEmail) {
    throw invalidShop("The order email is required");
  }
  const orderName = `#${input.orderNumber.trim().replace(/^#/, "")}`;
  const url = new URL(
    `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/orders.json`,
  );
  url.searchParams.set("name", orderName);
  url.searchParams.set("status", "any");
  url.searchParams.set("limit", "5");
  url.searchParams.set(
    "fields",
    "name,email,created_at,financial_status,fulfillment_status,total_price,currency,cancelled_at,fulfillments",
  );

  const response = await safeHttpRequest(
    {
      url: url.toString(),
      method: "GET",
      headers: {
        accept: "application/json",
        "x-shopify-access-token": input.accessToken,
      },
      requireHttps: true,
      allowedHosts: [shop],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_RESPONSE_BYTES,
    },
    deps.safeHttpDeps,
  );

  const parsed = parseJson(response.bodyBuffer, ordersResponseSchema);
  if (response.status !== 200 || !parsed) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "shopify.remote_error",
      message: `Shopify order lookup failed with HTTP ${response.status}`,
    });
  }

  const order = parsed.orders.find(
    (candidate) =>
      candidate.name === orderName &&
      candidate.email?.trim().toLowerCase() === wantedEmail,
  );
  if (!order) {
    return null;
  }

  const fulfillments = order.fulfillments ?? [];
  return {
    orderNumber: order.name,
    createdAt: order.created_at,
    financialStatus: order.financial_status ?? null,
    fulfillmentStatus: order.fulfillment_status ?? null,
    totalPrice: order.total_price,
    currency: order.currency,
    cancelledAt: order.cancelled_at ?? null,
    trackingNumbers: fulfillments.flatMap((f) => f.tracking_numbers ?? []),
    trackingUrls: fulfillments.flatMap((f) => f.tracking_urls ?? []),
  };
}

/**
 * Subscribes the shop's order webhooks (#532) to `address`, the app's
 * signed webhook URL. Returns the topics now subscribed: created, or
 * already subscribed to this address (Shopify answers 422 "has already been
 * taken"). Any other answer (e.g. the app lacks protected customer data
 * access for order topics) leaves that topic out.
 */
export async function subscribeShopifyOrderWebhooks(
  input: {
    shop: string;
    accessToken: string;
    address: string;
    topics: readonly string[];
  },
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<string[]> {
  const shop = normalizeShopDomain(input.shop);
  const subscribed: string[] = [];
  for (const topic of input.topics) {
    const response = await safeHttpRequest(
      {
        url: `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/webhooks.json`,
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "x-shopify-access-token": input.accessToken,
        },
        body: JSON.stringify({
          webhook: { topic, address: input.address, format: "json" },
        }),
        requireHttps: true,
        allowedHosts: [shop],
        maxRedirects: 0,
        sameOriginOnly: true,
        timeoutMs: REQUEST_TIMEOUT_MS,
        maxBytes: MAX_RESPONSE_BYTES,
      },
      deps.safeHttpDeps,
    );
    const alreadySubscribed =
      response.status === 422 &&
      /already been taken/i.test(response.bodyBuffer.toString("utf8"));
    if (response.status === 201 || alreadySubscribed) subscribed.push(topic);
  }
  return subscribed;
}

/**
 * Revokes the app's access token (uninstalls the app from the shop). Returns
 * true when Shopify confirms or the token is already invalid.
 */
export async function revokeShopifyAccess(
  input: { shop: string; accessToken: string },
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<boolean> {
  const shop = normalizeShopDomain(input.shop);
  const response = await safeHttpRequest(
    {
      url: `https://${shop}/admin/api_permissions/current.json`,
      method: "DELETE",
      headers: {
        accept: "application/json",
        "x-shopify-access-token": input.accessToken,
      },
      requireHttps: true,
      allowedHosts: [shop],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_RESPONSE_BYTES,
    },
    deps.safeHttpDeps,
  );
  return (
    (response.status >= 200 && response.status < 300) ||
    response.status === 401 ||
    response.status === 404
  );
}

/**
 * A 503 for a Shopify webhook that cannot be handled right now (the shop is
 * locked, or Shopify cannot tell us what we need): Shopify sends it again.
 */
export function shopifyRetryLater(message: string): HttpException {
  return new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
    code: "shopify.retry_later",
    message,
  });
}

/**
 * Whether the app is still installed on the shop for this token, asked with
 * `shop.json` (only the shop's id). Only 401 and 404 mean it is not. A 429,
 * a 5xx or no answer throws `shopifyRetryLater` (503): it does not tell.
 */
export async function isShopifyAppInstalled(
  input: { shop: string; accessToken: string },
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<boolean> {
  const shop = normalizeShopDomain(input.shop);
  const response = await safeHttpRequest(
    {
      url: `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/shop.json?fields=id`,
      method: "GET",
      headers: {
        accept: "application/json",
        "x-shopify-access-token": input.accessToken,
      },
      requireHttps: true,
      allowedHosts: [shop],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_RESPONSE_BYTES,
    },
    deps.safeHttpDeps,
  ).catch(() => {
    throw shopifyRetryLater("Shopify could not be reached");
  });
  if (response.status === 401 || response.status === 404) return false;
  if (response.status === 429 || response.status >= 500) {
    throw shopifyRetryLater(`Shopify answered HTTP ${response.status}`);
  }
  return true;
}

function parseJson<T extends z.ZodType>(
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
