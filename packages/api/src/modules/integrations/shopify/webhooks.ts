import { Hono } from "hono";
import * as z from "zod";

import { logger } from "@workspace/shared/logger";

import { env } from "../../../env";
import {
  eraseStoreCarts,
  redactCustomerCarts,
} from "../../whatsapp/abandoned-carts";
import { internationalPhone } from "../../whatsapp/event-templates";
import {
  handleShopifyCartOrder,
  handleShopifyCheckout,
  isShopifyCartTopic,
  parseShopifyCheckout,
} from "./cart-events";
import { disconnectShopifyShopOwner, withShopifyShopOwner } from "./connection";
import {
  dbShopifyOrderDataStore,
  dispatchShopifyOrderEvent,
  isShopifyOrderTopic,
  parseShopifyOrder,
  shopifyOrderIdSchema,
} from "./order-events";
import { normalizeShopDomain, verifyShopifyWebhookHmac } from "./service";

import type { ShopifyCheckout } from "./cart-events";
import type {
  DisconnectShopifyShopInput,
  ShopifyHttpDeps,
  ShopifyShopDisconnect,
} from "./connection";
import type { ShopifyOrderDataStore, ShopifyOrderEvent } from "./order-events";

/** Topics that remove the shop's stored credentials. */
const DISCONNECT_TOPICS = new Set(["app/uninstalled", "shop/redact"]);

/**
 * GDPR topics about one customer. Order lookups are passed through and never
 * stored; order webhooks leave a send-log row and, when sent, the WhatsApp
 * message filled from the order (#532). A redact erases both for the listed
 * orders; a data request tells each workspace holding them where they are.
 * Both follow the data, not the connection: a workspace that lost the shop
 * (#577) still holds what earlier events left there.
 */
const CUSTOMER_TOPICS = new Set(["customers/data_request", "customers/redact"]);

const customerRequestSchema = z
  .object({
    orders_to_redact: z.array(shopifyOrderIdSchema).nullable().optional(),
    orders_requested: z.array(shopifyOrderIdSchema).nullable().optional(),
    customer: z
      .object({ phone: z.string().nullable().optional() })
      .loose()
      .nullable()
      .optional()
      .catch(null),
  })
  .loose();

/** The one workspace a shop is connected to (#577), as webhooks reach it. */
export interface ShopifyCredentialStore {
  /**
   * Hands an order event to the workspace connected to its shop (#532), in
   * a transaction that holds that connection, so a disconnect waits for it
   * and an event after one stores nothing. Returns that workspace; null
   * when the shop is connected to none.
   */
  deliverOrderEvent: (event: ShopifyOrderEvent) => Promise<string | null>;
  /**
   * Hands an abandoned checkout to the shop's workspace (#535), as an order
   * event. Returns that workspace; null when none holds the shop.
   */
  deliverCheckout?: (input: {
    shop: string;
    checkout: ShopifyCheckout;
  }) => Promise<string | null>;
  /**
   * Disconnects the workspace connected to the shop: deletes its
   * `integration:shopify:*` rows. `kept` when the webhook is about an
   * earlier install of the shop; `not_connected` when none is connected.
   */
  disconnectShop: (
    input: DisconnectShopifyShopInput,
  ) => Promise<ShopifyShopDisconnect>;
}

export interface ShopifyWebhookDeps {
  getClientSecret: () => string | undefined;
  store: ShopifyCredentialStore;
  /** What order events left, for the GDPR topics (#532). */
  orderData?: ShopifyOrderDataStore;
}

/**
 * Hands an order event to the workspace connected to the shop. A failure
 * throws (500) so Shopify retries; a retry of an event already handled is
 * skipped (each event is logged once per workspace). Returns how many
 * workspaces it was handed to: 1, or 0 when none holds the shop.
 */
export async function handleShopifyOrderEvent(
  rawShop: string,
  topic: string,
  rawBody: Buffer,
  store: ShopifyCredentialStore,
): Promise<number> {
  if (!isShopifyOrderTopic(topic)) return 0;
  let shop: string;
  try {
    shop = normalizeShopDomain(rawShop);
  } catch {
    return 0;
  }
  const order = parseShopifyOrder(rawBody);
  if (!order) return 0;
  const workspaceId = await store.deliverOrderEvent({ topic, shop, order });
  return workspaceId ? 1 : 0;
}

/**
 * Hands an abandoned checkout to the workspace connected to the shop
 * (#535). A failure throws (500) so Shopify retries; a retry changes
 * nothing. Returns 1, or 0 when none holds the shop or the body is no
 * checkout.
 */
export async function handleShopifyCheckoutEvent(
  rawShop: string,
  rawBody: Buffer,
  store: ShopifyCredentialStore,
): Promise<number> {
  if (!store.deliverCheckout) return 0;
  let shop: string;
  try {
    shop = normalizeShopDomain(rawShop);
  } catch {
    return 0;
  }
  const checkout = parseShopifyCheckout(rawBody);
  if (!checkout) return 0;
  return (await store.deliverCheckout({ shop, checkout })) ? 1 : 0;
}

/**
 * A customer's GDPR request: `customers/redact` erases what the listed
 * orders' events left, `customers/data_request` reports where it is. Returns
 * how many workspaces held any; 0 for another topic, shop or body.
 */
export async function handleShopifyCustomerRequest(
  rawShop: string,
  topic: string,
  rawBody: Buffer,
  orderData: ShopifyOrderDataStore,
): Promise<number> {
  if (!CUSTOMER_TOPICS.has(topic)) return 0;
  let shop: string;
  try {
    shop = normalizeShopDomain(rawShop);
  } catch {
    return 0;
  }
  let body: z.infer<typeof customerRequestSchema>;
  try {
    const parsed = customerRequestSchema.safeParse(
      JSON.parse(rawBody.toString("utf8")),
    );
    if (!parsed.success) return 0;
    body = parsed.data;
  } catch {
    return 0;
  }
  if (topic === "customers/redact") {
    // Their abandoned carts still waiting (#535): no reminder goes.
    const phone = internationalPhone(body.customer?.phone);
    if (phone) await redactCustomerCarts("shopify", shop, phone);
    const orderIds = body.orders_to_redact ?? [];
    return orderIds.length ? orderData.erase({ shop, orderIds, topic }) : 0;
  }
  const orderIds = body.orders_requested ?? [];
  return orderIds.length ? orderData.report({ shop, orderIds, topic }) : 0;
}

/**
 * Disconnects the workspace connected to `rawShop`, unless the webhook was
 * triggered (`triggeredAt`) for an earlier install (`kept`). Retries are
 * no-ops: none is connected any more (`not_connected`).
 */
export async function disconnectShopifyShop(
  rawShop: string,
  topic: string,
  store: ShopifyCredentialStore,
  triggeredAt: Date | null = null,
): Promise<ShopifyShopDisconnect> {
  let shop: string;
  try {
    shop = normalizeShopDomain(rawShop);
  } catch {
    return { status: "not_connected" };
  }
  return store.disconnectShop({ shop, topic, triggeredAt });
}

/** `X-Shopify-Triggered-At` as a date; null when missing or unreadable. */
function parseTriggeredAt(raw: string | undefined): Date | null {
  if (!raw) return null;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : new Date(at);
}

/**
 * Erases what every order event of the shop left (`shop/redact`), except,
 * for an owner the redact did not disconnect (it installed the app again),
 * what it stored since that authorization.
 */
async function eraseShopOrderData(
  rawShop: string,
  orderData: ShopifyOrderDataStore,
  disconnect: ShopifyShopDisconnect,
): Promise<number> {
  let shop: string;
  try {
    shop = normalizeShopDomain(rawShop);
  } catch {
    return 0;
  }
  const keep =
    disconnect.status === "kept"
      ? { workspaceId: disconnect.workspaceId, since: disconnect.authorizedAt }
      : undefined;
  // The shop's abandoned carts (#535) go with its orders' data.
  await eraseStoreCarts("shopify", shop, keep);
  return orderData.erase({ shop, orderIds: null, topic: "shop/redact", keep });
}

/** The store backed by the database; `deps` reach Shopify (`shop/redact`). */
export function createDbShopifyCredentialStore(
  deps: ShopifyHttpDeps = {},
): ShopifyCredentialStore {
  return {
    deliverOrderEvent: (event) =>
      withShopifyShopOwner(event.shop, async (tx, workspaceId) => {
        // A new order may be an abandoned cart bought (#535).
        if (event.topic === "orders/create") {
          await handleShopifyCartOrder(
            tx,
            workspaceId,
            event.shop,
            event.order,
          );
        }
        return dispatchShopifyOrderEvent(tx, workspaceId, event);
      }),
    deliverCheckout: ({ shop, checkout }) =>
      withShopifyShopOwner(shop, (tx, workspaceId) =>
        handleShopifyCheckout(tx, workspaceId, shop, checkout),
      ),
    disconnectShop: (input) => disconnectShopifyShopOwner(input, deps),
  };
}

export const dbShopifyCredentialStore = createDbShopifyCredentialStore();

const webhookShopSchema = z
  .object({
    shop_domain: z.string().nullish(),
    myshopify_domain: z.string().nullish(),
  })
  .loose();

/**
 * The shop a webhook is about; null when the request is no Shopify webhook.
 * Only the body is signed, not the headers: it must be a JSON object, which
 * nothing else signed with the client secret is, and a shop it names must be
 * the header's. Orders name none, and an uninstall may send null.
 */
function shopFromRequest(
  headerShop: string | undefined,
  rawBody: Buffer,
): string | null {
  let body: unknown;
  try {
    body = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return null;
  }
  const parsed = webhookShopSchema.safeParse(body);
  if (!parsed.success) return null;
  const signedShop = parsed.data.shop_domain ?? parsed.data.myshopify_domain;
  if (!signedShop) return headerShop ?? "";
  if (headerShop && headerShop.toLowerCase() !== signedShop.toLowerCase()) {
    return null;
  }
  return signedShop;
}

/**
 * Shopify's mandatory webhooks (app/uninstalled and the GDPR topics) and the
 * order topics subscribed on connect (#532), all on one URL. Only a request
 * signed with the app secret is acted on; anything else gets 401. Signed
 * requests get 200 once handled, so Shopify does not retry them.
 */
export function createShopifyWebhookRouter(
  deps: ShopifyWebhookDeps = {
    getClientSecret: () => env.SHOPIFY_CLIENT_SECRET,
    store: dbShopifyCredentialStore,
    orderData: dbShopifyOrderDataStore,
  },
) {
  const orderData = deps.orderData ?? dbShopifyOrderDataStore;
  return new Hono().post("/", async (c) => {
    const rawBody = Buffer.from(await c.req.arrayBuffer());
    const clientSecret = deps.getClientSecret();
    if (
      !clientSecret ||
      !verifyShopifyWebhookHmac(
        rawBody,
        c.req.header("x-shopify-hmac-sha256"),
        clientSecret,
      )
    ) {
      return c.json({ error: "invalid_signature" }, 401);
    }

    const topic = c.req.header("x-shopify-topic") ?? "";
    const shop = shopFromRequest(
      c.req.header("x-shopify-shop-domain"),
      rawBody,
    );
    if (shop === null) {
      logger.warn({ topic }, "Shopify webhook refused: not about its shop");
      return c.json({ error: "invalid_payload" }, 401);
    }

    if (DISCONNECT_TOPICS.has(topic)) {
      const disconnect = await disconnectShopifyShop(
        shop,
        topic,
        deps.store,
        parseTriggeredAt(c.req.header("x-shopify-triggered-at")),
      );
      // 48 hours after an uninstall: nothing of the shop's orders is kept.
      const erased =
        topic === "shop/redact"
          ? await eraseShopOrderData(shop, orderData, disconnect)
          : 0;
      logger.info(
        { topic, owner: disconnect.status, erased },
        "Shopify webhook handled",
      );
    } else if (CUSTOMER_TOPICS.has(topic)) {
      const workspaces = await handleShopifyCustomerRequest(
        shop,
        topic,
        rawBody,
        orderData,
      );
      logger.info({ topic, workspaces }, "Shopify customer webhook handled");
    } else if (isShopifyOrderTopic(topic)) {
      const workspaces = await handleShopifyOrderEvent(
        shop,
        topic,
        rawBody,
        deps.store,
      );
      logger.info({ topic, workspaces }, "Shopify order webhook handled");
    } else if (isShopifyCartTopic(topic)) {
      const workspaces = await handleShopifyCheckoutEvent(
        shop,
        rawBody,
        deps.store,
      );
      logger.info({ topic, workspaces }, "Shopify checkout webhook handled");
    }
    return c.json({ received: true }, 200);
  });
}

export const shopifyWebhookRouter = createShopifyWebhookRouter();
