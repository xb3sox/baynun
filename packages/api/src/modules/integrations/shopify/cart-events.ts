/**
 * Shopify abandoned checkouts (#535): `checkouts/create` and
 * `checkouts/update` record the cart for the reminder; a completed
 * checkout, or an `orders/create` carrying its `checkout_token`, is the
 * cart's order. The webhook router verifies the HMAC and finds the shop's
 * one workspace (#577); the reminder itself is sent later by the worker.
 */
import * as z from "zod";

import {
  recordAbandonedCart,
  recordCartOrder,
} from "../../whatsapp/abandoned-carts";
import { internationalPhone } from "../../whatsapp/event-templates";
import { shopifyOrderTopicOf } from "./order-events";

import type { AuditTx } from "../../audit/service";
import type { ShopifyOrderTopic } from "./order-events";
import type { WhatsAppEvent } from "@workspace/shared/constants";

export const SHOPIFY_CART_TOPICS = [
  "checkouts/create",
  "checkouts/update",
] as const;

export type ShopifyCartTopic = (typeof SHOPIFY_CART_TOPICS)[number];

/** Any topic Baynun subscribes a store to for WhatsApp events. */
export type ShopifyEventTopic = ShopifyOrderTopic | ShopifyCartTopic;

export function isShopifyCartTopic(topic: string): topic is ShopifyCartTopic {
  return (SHOPIFY_CART_TOPICS as readonly string[]).includes(topic);
}

/**
 * The topics an event needs: an abandoned cart needs its checkouts, and
 * new orders to see the cart bought. Empty for one Shopify does not send.
 */
export function shopifyTopicsOf(event: WhatsAppEvent): ShopifyEventTopic[] {
  if (event === "cart_abandoned") {
    return [...SHOPIFY_CART_TOPICS, "orders/create"];
  }
  const topic = shopifyOrderTopicOf(event);
  return topic ? [topic] : [];
}

const text = z.string().nullable().optional().catch(null);

export const shopifyCheckoutSchema = z
  .object({
    token: z.string().min(1).max(128),
    phone: text,
    customer_locale: text,
    total_price: text,
    currency: text,
    presentment_currency: text,
    abandoned_checkout_url: text,
    created_at: text,
    updated_at: text,
    completed_at: text,
    customer: z
      .object({ first_name: text, phone: text })
      .loose()
      .nullable()
      .optional()
      .catch(null),
  })
  .loose();

export type ShopifyCheckout = z.infer<typeof shopifyCheckoutSchema>;

/** The checkout of a webhook body; null when it is not one. */
export function parseShopifyCheckout(rawBody: Buffer): ShopifyCheckout | null {
  try {
    const parsed = shopifyCheckoutSchema.safeParse(
      JSON.parse(rawBody.toString("utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const first = (...values: (string | null | undefined)[]) =>
  values.find((value) => value?.trim()) ?? null;

function dateOf(value: string | null | undefined): Date | null {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? null : new Date(time);
}

const amountOf = (value: string | null | undefined) => {
  const amount = value ? Number(value) : Number.NaN;
  return Number.isFinite(amount) ? amount : null;
};

/**
 * Records the checkout for the workspace (in the caller's transaction): a
 * completed one is the cart's order. Only the buyer's own phone is
 * reminded, never an address's (its owner may be someone else).
 */
export async function handleShopifyCheckout(
  tx: AuditTx,
  workspaceId: string,
  shop: string,
  checkout: ShopifyCheckout,
  now: Date = new Date(),
): Promise<void> {
  const currency = first(checkout.currency, checkout.presentment_currency);
  const cart = { platform: "shopify" as const, store: shop };
  if (checkout.completed_at) {
    await recordCartOrder(
      tx,
      workspaceId,
      {
        ...cart,
        cartId: checkout.token,
        orderId: null,
        total: amountOf(checkout.total_price),
        currency,
      },
      now,
    );
    return;
  }
  await recordAbandonedCart(
    tx,
    workspaceId,
    {
      ...cart,
      cartId: checkout.token,
      phone: internationalPhone(
        first(checkout.phone, checkout.customer?.phone),
      ),
      customerName: first(checkout.customer?.first_name),
      cartUrl: checkout.abandoned_checkout_url ?? null,
      language: checkout.customer_locale ?? null,
      total: amountOf(checkout.total_price),
      currency,
      abandonedAt:
        dateOf(checkout.updated_at) ?? dateOf(checkout.created_at) ?? now,
    },
    now,
  );
}

const orderCheckoutSchema = z
  .object({
    id: z.union([z.number(), z.string()]).transform(String),
    checkout_token: z.string().min(1).max(128).nullable().optional(),
    total_price: text,
    currency: text,
  })
  .loose();

/** An `orders/create` of a checkout: the cart bought. */
export async function handleShopifyCartOrder(
  tx: AuditTx,
  workspaceId: string,
  shop: string,
  order: unknown,
  now: Date = new Date(),
): Promise<void> {
  const parsed = orderCheckoutSchema.safeParse(order);
  if (!parsed.success || !parsed.data.checkout_token) return;
  await recordCartOrder(
    tx,
    workspaceId,
    {
      platform: "shopify",
      store: shop,
      cartId: parsed.data.checkout_token,
      orderId: parsed.data.id,
      total: amountOf(parsed.data.total_price),
      currency: parsed.data.currency ?? null,
    },
    now,
  );
}
