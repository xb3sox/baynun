/**
 * Shopify order webhooks that send WhatsApp event templates (#532):
 * `orders/create` (new order) and `orders/fulfilled` (order shipped). The
 * webhook router verifies the HMAC and finds the one workspace connected to
 * the shop (#577); this module reads the order and hands it to the WhatsApp
 * event dispatcher. The order itself is never stored: only the filled
 * template (as the WhatsApp message) and the send log row.
 */
import * as z from "zod";

import { and, eq, ne } from "@workspace/db";
import { whatsappEventSend } from "@workspace/db/schema";

import {
  dispatchWhatsAppEvent,
  eraseEventSends,
  reportEventSends,
} from "../../whatsapp/event-templates";

import type { AuditTx } from "../../audit/service";
import type {
  EventSendKeep,
  EventSendSelector,
  WhatsAppEventOutcome,
  WhatsAppEventValues,
} from "../../whatsapp/event-templates";
import type { WhatsAppEvent } from "@workspace/shared/constants";

/** Topics subscribed on connect, and the event each one is. */
export const SHOPIFY_ORDER_TOPICS = {
  "orders/create": "order_created",
  "orders/fulfilled": "order_fulfilled",
} as const satisfies Record<string, WhatsAppEvent>;

export type ShopifyOrderTopic = keyof typeof SHOPIFY_ORDER_TOPICS;

export function isShopifyOrderTopic(topic: string): topic is ShopifyOrderTopic {
  return Object.hasOwn(SHOPIFY_ORDER_TOPICS, topic);
}

const ORDER_TOPICS =
  Object.keys(SHOPIFY_ORDER_TOPICS).filter(isShopifyOrderTopic);

/** The topic that delivers an event; null for one Shopify does not send. */
export function shopifyOrderTopicOf(
  event: WhatsAppEvent,
): ShopifyOrderTopic | null {
  return (
    ORDER_TOPICS.find((topic) => SHOPIFY_ORDER_TOPICS[topic] === event) ?? null
  );
}

/** The send-log key of one order event (`shopify:<shop>:<topic>:<id>`). */
export function shopifyOrderEventKey(
  shop: string,
  topic: ShopifyOrderTopic,
  orderId: number | string,
): string {
  return `shopify:${shop}:${topic}:${orderId}`;
}

const text = z.string().nullable().optional();

const personSchema = z
  .object({ first_name: text, phone: text })
  .loose()
  .nullable()
  .optional();

/** A Shopify order id, as a number or a numeric string. */
export const shopifyOrderIdSchema = z.union([
  z.number().int().positive(),
  z.string().regex(/^\d+$/),
]);

export const shopifyOrderSchema = z
  .object({
    id: shopifyOrderIdSchema,
    name: text,
    order_number: z.number().int().nullable().optional(),
    phone: text,
    customer_locale: text,
    total_price: text,
    currency: text,
    order_status_url: text,
    customer: personSchema,
    shipping_address: personSchema,
    billing_address: personSchema,
    fulfillments: z
      .array(
        z
          .object({
            tracking_number: text,
            tracking_numbers: z.array(z.string()).nullable().optional(),
            tracking_url: text,
            tracking_urls: z.array(z.string()).nullable().optional(),
          })
          .loose(),
      )
      .nullable()
      .optional(),
  })
  .loose();

export type ShopifyOrder = z.infer<typeof shopifyOrderSchema>;

export interface ShopifyOrderEvent {
  topic: ShopifyOrderTopic;
  /** Normalized `<store>.myshopify.com` the webhook is for. */
  shop: string;
  order: ShopifyOrder;
}

/** The order from a webhook body; null when it is not an order. */
export function parseShopifyOrder(rawBody: Buffer): ShopifyOrder | null {
  try {
    const parsed = shopifyOrderSchema.safeParse(
      JSON.parse(rawBody.toString("utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const first = (...values: (string | null | undefined)[]) =>
  values.find((value) => value?.trim()) ?? null;

type ShopifyAddress = NonNullable<ShopifyOrder["shipping_address"]>;

/**
 * Who an order notice goes to: the buyer's own phone (the order's, else the
 * customer's). Without one, an address's phone, with that `address`: its
 * owner may not be the buyer (a gift's recipient).
 */
export interface ShopifyOrderRecipient {
  phone: string | null;
  /** The address the phone came from; null when it is the buyer's own. */
  address: ShopifyAddress | null;
}

export function shopifyOrderRecipient(
  order: ShopifyOrder,
): ShopifyOrderRecipient {
  const buyerPhone = first(order.phone, order.customer?.phone);
  if (buyerPhone) return { phone: buyerPhone, address: null };
  const address =
    [order.shipping_address, order.billing_address].find((entry) =>
      entry?.phone?.trim(),
    ) ?? null;
  return { phone: address?.phone ?? null, address };
}

/**
 * The values a template mapped to the order event can use. A notice to an
 * address's phone is named after that address and leaves out the buyer's
 * total and order status link (which opens the buyer's order page), so a
 * template that needs them is skipped (`missing_value`).
 */
export function shopifyOrderValues(
  order: ShopifyOrder,
  contactName: string | null,
): WhatsAppEventValues {
  const { address } = shopifyOrderRecipient(order);
  // The latest fulfillment carries the tracking of the shipment just sent.
  const shipment = order.fulfillments?.at(-1);
  return {
    customer_name: address
      ? first(address.first_name, contactName)
      : first(
          order.customer?.first_name,
          order.billing_address?.first_name,
          contactName,
        ),
    order_number: first(
      order.name,
      order.order_number ? `#${order.order_number}` : null,
    ),
    order_total:
      !address && order.total_price && order.currency
        ? `${order.total_price} ${order.currency}`
        : null,
    order_status_url: address ? null : order.order_status_url,
    tracking_number: first(
      shipment?.tracking_number,
      shipment?.tracking_numbers?.[0],
    ),
    tracking_url: first(shipment?.tracking_url, shipment?.tracking_urls?.[0]),
  };
}

/**
 * Sends the template the workspace mapped to this order event, if any, in
 * the caller's transaction (the one holding the shop's owner row, #577).
 * An event a former owner of the shop already handled is `repeated`:
 * Shopify retries one it got no answer for, also after the shop moved to
 * another workspace.
 */
export async function dispatchShopifyOrderEvent(
  tx: AuditTx,
  workspaceId: string,
  { topic, shop, order }: ShopifyOrderEvent,
): Promise<WhatsAppEventOutcome> {
  const eventKey = shopifyOrderEventKey(shop, topic, order.id);
  const [handled] = await tx
    .select({ id: whatsappEventSend.id })
    .from(whatsappEventSend)
    .where(
      and(
        eq(whatsappEventSend.eventKey, eventKey),
        ne(whatsappEventSend.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (handled) return { outcome: "repeated" };
  return dispatchWhatsAppEvent(tx, {
    workspaceId,
    event: SHOPIFY_ORDER_TOPICS[topic],
    eventKey,
    target: { phone: shopifyOrderRecipient(order).phone },
    language: order.customer_locale ?? null,
    values: ({ contactName }) => shopifyOrderValues(order, contactName),
  });
}

/**
 * What a shop's order events left in Baynun (#532): their send-log rows and
 * the messages they queued (the buyer's name, order number, total and links
 * are filled into the text). The GDPR webhooks act on it.
 */
export interface ShopifyOrderDataStore {
  /**
   * Erases it for these orders, or for every order of the shop (null), but
   * not what `keep` names (only with every order).
   */
  erase: (input: {
    shop: string;
    orderIds: readonly (number | string)[] | null;
    topic: string;
    keep?: EventSendKeep;
  }) => Promise<number>;
  /** Tells each workspace holding it for these orders where it is. */
  report: (input: {
    shop: string;
    orderIds: readonly (number | string)[];
    topic: string;
  }) => Promise<number>;
}

function orderEvents(
  shop: string,
  orderIds: readonly (number | string)[] | null,
  keep?: EventSendKeep,
): EventSendSelector {
  if (!orderIds) return { eventKeyPrefix: `shopify:${shop}:`, keep };
  return {
    eventKeys: orderIds.flatMap((id) =>
      ORDER_TOPICS.map((topic) => shopifyOrderEventKey(shop, topic, id)),
    ),
  };
}

export const dbShopifyOrderDataStore: ShopifyOrderDataStore = {
  erase: async ({ shop, orderIds, topic, keep }) => {
    const erased = await eraseEventSends(orderEvents(shop, orderIds, keep), {
      action: "integration.shopify_data_erased",
      resourceType: "integration",
      resourceId: shop,
      diff: { shop, topic },
    });
    return erased.length;
  },
  report: async ({ shop, orderIds, topic }) => {
    const found = await reportEventSends(orderEvents(shop, orderIds), {
      action: "integration.shopify_data_requested",
      resourceType: "integration",
      resourceId: shop,
      diff: { shop, topic, orders: orderIds.map(String) },
    });
    return found.length;
  },
};
