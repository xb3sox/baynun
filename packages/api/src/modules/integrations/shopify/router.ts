import { Hono } from "hono";
import * as z from "zod";

import { and, eq, inArray } from "@workspace/db";
import { workspaceSecret } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../../env";
import {
  enforceAuth,
  enforceOrganizationPermission,
  validate,
} from "../../../middleware";
import { extractRequestAuditMeta } from "../../audit/service";
import { decryptWorkspaceSecret } from "../../tools/secrets-vault";
import { SHOPIFY_CART_TOPICS } from "./cart-events";
import { connectShopifyShop, disconnectShopifyWorkspace } from "./connection";
import { isShopifyOrderTopic, SHOPIFY_ORDER_TOPICS } from "./order-events";
import {
  buildShopifyInstallUrl,
  createShopifyState,
  exchangeShopifyCode,
  lookupShopifyOrder,
  normalizeShopDomain,
  SHOPIFY_ACCESS_TOKEN_SECRET,
  SHOPIFY_SHOP_DOMAIN_SECRET,
  subscribeShopifyOrderWebhooks,
  verifyShopifyCallbackHmac,
  verifyShopifyState,
} from "./service";

import type { SafeHttpDeps } from "../../core/safe-http";
import type { ShopifyEventTopic } from "./cart-events";
import type { ShopifyOAuthState } from "./service";
import type { StoreEventsStatus } from "@workspace/shared/constants";

const CALLBACK_PATH = "/api/integrations/shopify/callback";
const WEBHOOKS_PATH = "/api/integrations/shopify/webhooks";
const SHOPIFY_SECRET_NAMES = [
  SHOPIFY_ACCESS_TOKEN_SECRET,
  SHOPIFY_SHOP_DOMAIN_SECRET,
];

const installSchema = z.object({
  shop: z.string().trim().min(1).max(255),
});

const orderLookupSchema = z.object({
  orderNumber: z
    .string()
    .trim()
    .regex(/^#?[A-Za-z0-9-]{1,32}$/, "Invalid order number"),
  email: z.string().trim().email().max(254),
});

const callbackQuerySchema = z.object({
  code: z.string().min(1).max(512),
  shop: z.string().min(1).max(255),
  state: z.string().min(1).max(2048),
  hmac: z.string().min(1).max(128),
});

interface ShopifyAppConfig {
  clientId: string;
  clientSecret: string;
  baseUrl: string;
}

function getShopifyConfig(): ShopifyAppConfig {
  if (!env.SHOPIFY_CLIENT_ID || !env.SHOPIFY_CLIENT_SECRET || !env.URL) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "shopify.unconfigured",
      message: "Shopify app credentials are not configured",
    });
  }
  return {
    clientId: env.SHOPIFY_CLIENT_ID,
    clientSecret: env.SHOPIFY_CLIENT_SECRET,
    baseUrl: env.URL.replace(/\/+$/, ""),
  };
}

function verifyCallback(query: Record<string, string>): {
  config: ShopifyAppConfig;
  state: ShopifyOAuthState;
  code: string;
} {
  const config = getShopifyConfig();
  const parsed = callbackQuerySchema.safeParse(query);
  if (
    !parsed.success ||
    !verifyShopifyCallbackHmac(query, config.clientSecret)
  ) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "shopify.invalid_callback",
      message: "Shopify callback signature is invalid",
    });
  }
  const state = verifyShopifyState(parsed.data.state, config.clientSecret);
  if (state.shop !== normalizeShopDomain(parsed.data.shop)) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "shopify.invalid_state",
      message: "Shopify OAuth state does not match the shop",
    });
  }
  return { config, state, code: parsed.data.code };
}

/** The workspace's Shopify token and shop; null when it is not connected. */
async function findShopifyCredentials(
  workspaceId: string,
): Promise<{ accessToken: string; shop: string } | null> {
  const rows = await db
    .select()
    .from(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        inArray(workspaceSecret.name, SHOPIFY_SECRET_NAMES),
      ),
    );
  const values = new Map(
    rows.map((row) => [
      row.name,
      decryptWorkspaceSecret(row.workspaceId, row.name, row.encryptedValue),
    ]),
  );
  const accessToken = values.get(SHOPIFY_ACCESS_TOKEN_SECRET);
  const shop = values.get(SHOPIFY_SHOP_DOMAIN_SECRET);
  return accessToken && shop ? { accessToken, shop } : null;
}

function notConnected(): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "shopify.not_connected",
    message: "Shopify is not connected for this workspace",
  });
}

async function readShopifyCredentials(
  workspaceId: string,
): Promise<{ accessToken: string; shop: string }> {
  const credentials = await findShopifyCredentials(workspaceId);
  if (!credentials) throw notConnected();
  return credentials;
}

/**
 * Subscribes the workspace's store to order `topics`, idempotently (a topic
 * already subscribed counts). Called when an order event is mapped or
 * switched on, so a store connected before order events existed, or whose
 * subscription failed on connect, gets them without reconnecting. `failed`:
 * Shopify refused (e.g. the app lacks protected customer data access) or
 * could not be reached. Never throws: the caller's change is already saved.
 */
export async function ensureShopifyOrderWebhooks(
  workspaceId: string,
  topics: readonly ShopifyEventTopic[],
  deps: { safeHttpDeps?: SafeHttpDeps; baseUrl?: string } = {},
): Promise<StoreEventsStatus> {
  try {
    const credentials = await findShopifyCredentials(workspaceId);
    if (!credentials) return "not_connected";
    const baseUrl = deps.baseUrl ?? getShopifyConfig().baseUrl;
    const subscribed = await subscribeShopifyOrderWebhooks(
      { ...credentials, address: `${baseUrl}${WEBHOOKS_PATH}`, topics },
      { safeHttpDeps: deps.safeHttpDeps },
    );
    if (topics.every((topic) => subscribed.includes(topic))) {
      return "subscribed";
    }
    logger.warn(
      { workspaceId, topics, subscribed },
      "Shopify refused an order webhook subscription",
    );
    return "failed";
  } catch (error) {
    logger.warn(
      {
        workspaceId,
        error: error instanceof Error ? error.message : String(error),
      },
      "Shopify order webhook subscription failed",
    );
    return "failed";
  }
}

/**
 * Browser redirect target registered as the Shopify app's redirect URL. Auth
 * is per route: the webhooks mounted next to it are signed, not signed in.
 */
export const shopifyCallbackRouter = new Hono().get(
  "/callback",
  enforceAuth,
  (c, next) =>
    enforceOrganizationPermission({
      organizationId: verifyCallback(c.req.query()).state.workspaceId,
      permissions: { agent: ["tools"] },
    })(c, next),
  async (c) => {
    const { config, state, code } = verifyCallback(c.req.query());
    const userId = c.var.user.id;
    if (state.userId !== userId) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "shopify.invalid_state",
        message: "Shopify OAuth was started by a different user",
      });
    }

    // Before the exchange: an uninstall Shopify triggers after this point
    // is about the install this callback completes.
    const authorizedAt = new Date();
    const accessToken = await exchangeShopifyCode({
      shop: state.shop,
      code,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
    });

    // The newest authorization takes over the shop (#577).
    const { disconnected } = await connectShopifyShop({
      workspaceId: state.workspaceId,
      userId,
      shop: state.shop,
      accessToken,
      authorizedAt,
      requestMeta: extractRequestAuditMeta(c),
    });
    if (disconnected > 0) {
      logger.info(
        { disconnected },
        "Shopify shop moved from another workspace",
      );
    }

    // Order events for WhatsApp templates (#532). Best effort: the store
    // stays connected without them; mapping an order event (or switching it
    // on) subscribes again and tells the owner when Shopify refuses.
    // Abandoned checkouts too (#535): kept only once recovery is mapped.
    const status = await ensureShopifyOrderWebhooks(
      state.workspaceId,
      [
        ...Object.keys(SHOPIFY_ORDER_TOPICS).filter(isShopifyOrderTopic),
        ...SHOPIFY_CART_TOPICS,
      ],
      { baseUrl: config.baseUrl },
    );
    logger.info({ status }, "Shopify order webhooks on connect");

    return c.redirect(`${config.baseUrl}/dashboard?shopify=connected`, 302);
  },
);

/** Workspace-scoped Shopify endpoints: /organizations/:id/integrations/shopify */
export const shopifyRouter = new Hono()
  .use(enforceAuth)
  .use((c, next) =>
    enforceOrganizationPermission({
      organizationId: c.req.param("id"),
      permissions: { agent: ["tools"] },
    })(c, next),
  )
  .post("/install", validate("json", installSchema), async (c) => {
    const config = getShopifyConfig();
    const shop = normalizeShopDomain(c.req.valid("json").shop);
    const state = createShopifyState(
      {
        workspaceId: c.req.param("id") ?? "",
        userId: c.var.user.id,
        shop,
      },
      config.clientSecret,
    );
    const url = buildShopifyInstallUrl({
      shop,
      clientId: config.clientId,
      redirectUri: `${config.baseUrl}${CALLBACK_PATH}`,
      state,
    });
    return c.json({ url });
  })
  .post("/orders/lookup", validate("json", orderLookupSchema), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const body = c.req.valid("json");

    const { accessToken, shop } = await readShopifyCredentials(workspaceId);

    const order = await lookupShopifyOrder({
      shop,
      accessToken,
      orderNumber: body.orderNumber,
      email: body.email,
    });
    if (!order) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "shopify.order_not_found",
        message: "No matching order was found",
      });
    }
    return c.json({ order });
  })
  .delete("/", async (c) => {
    // Removed, then revoked, under the shop's lock: a takeover by another
    // workspace that commits first is never uninstalled from here.
    const disconnected = await disconnectShopifyWorkspace({
      workspaceId: c.req.param("id") ?? "",
      audit: {
        actorType: "user",
        actorId: c.var.user.id,
        ...extractRequestAuditMeta(c),
      },
    });
    if (!disconnected) throw notConnected();
    return c.json({ disconnected: true, isRevoked: disconnected.isRevoked });
  });
