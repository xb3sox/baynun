/**
 * Salla abandoned carts (#535): `abandoned.cart` and its `.update` record
 * the cart for the reminder; `abandoned.cart.purchased`, or an
 * `order.created` carrying its `cart_reference_id`, is the cart's order.
 * The webhook router verifies the signature and finds the store's
 * workspaces; the reminder itself is sent later by the worker.
 */
import * as z from "zod";

import {
  recordAbandonedCart,
  recordCartOrder,
} from "../../whatsapp/abandoned-carts";
import { sallaCustomerPhone } from "./order-events";

import type { AuditTx } from "../../audit/service";

const CART_EVENTS = new Set(["abandoned.cart", "abandoned.cart.update"]);
const PURCHASED_EVENT = "abandoned.cart.purchased";

const text = z.string().nullable().optional().catch(null);
const idSchema = z.union([z.number(), z.string().min(1)]).transform(String);
const optional = <T extends z.ZodType>(schema: T) =>
  schema.nullable().optional().catch(null);
const amountSchema = optional(
  z.union([
    z.coerce.number(),
    z.object({ amount: z.coerce.number(), currency: text }).loose(),
  ]),
);

const webhookSchema = z
  .object({
    event: z.string(),
    merchant: idSchema,
    created_at: text,
    data: z
      .object({
        id: idSchema,
        cart_reference_id: optional(idSchema),
        total: amountSchema,
        amounts: optional(z.object({ total: amountSchema }).loose()),
        currency: text,
        checkout_url: text,
        customer: optional(
          z
            .object({
              name: text,
              first_name: text,
              last_name: text,
              mobile: optional(z.union([z.number(), z.string()])),
              mobile_code: optional(
                z.union([z.string(), z.number()]).transform(String),
              ),
            })
            .loose(),
        ),
      })
      .loose(),
  })
  .loose();

type SallaAmount = z.infer<typeof amountSchema>;

function amountOf(value: SallaAmount): {
  amount: number | null;
  currency: string | null;
} {
  if (typeof value === "number") return { amount: value, currency: null };
  return { amount: value?.amount ?? null, currency: value?.currency ?? null };
}

/** A Salla webhook as a cart, or a cart's order; null for anything else. */
export type SallaCartEvent =
  | { kind: "cart"; merchantId: string; payload: SallaCartPayload }
  | { kind: "order"; merchantId: string; payload: SallaCartPayload };

type SallaCartPayload = z.infer<typeof webhookSchema>;

export function parseSallaCartEvent(payload: unknown): SallaCartEvent | null {
  const parsed = webhookSchema.safeParse(payload);
  if (!parsed.success) return null;
  const { event, merchant } = parsed.data;
  if (CART_EVENTS.has(event)) {
    return { kind: "cart", merchantId: merchant, payload: parsed.data };
  }
  if (
    event === PURCHASED_EVENT ||
    (event === "order.created" && parsed.data.data.cart_reference_id)
  ) {
    return { kind: "order", merchantId: merchant, payload: parsed.data };
  }
  return null;
}

/** Hands the cart event to one workspace of the store (caller's tx). */
export async function handleSallaCartEvent(
  tx: AuditTx,
  workspaceId: string,
  { kind, merchantId, payload }: SallaCartEvent,
  now: Date = new Date(),
): Promise<void> {
  const { data } = payload;
  const total = amountOf(data.amounts?.total ?? data.total);
  const currency = total.currency ?? data.currency ?? null;
  if (kind === "order") {
    const isOrder = payload.event === "order.created";
    await recordCartOrder(
      tx,
      workspaceId,
      {
        platform: "salla",
        store: merchantId,
        cartId: isOrder ? (data.cart_reference_id ?? data.id) : data.id,
        orderId: isOrder ? data.id : null,
        total: total.amount,
        currency,
      },
      now,
    );
    return;
  }
  const customer = data.customer;
  const eventTime = payload.created_at
    ? Date.parse(payload.created_at)
    : Number.NaN;
  await recordAbandonedCart(
    tx,
    workspaceId,
    {
      platform: "salla",
      store: merchantId,
      cartId: data.id,
      phone: sallaCustomerPhone(customer),
      customerName:
        customer?.name ??
        ([customer?.first_name, customer?.last_name]
          .filter(Boolean)
          .join(" ") ||
          null),
      cartUrl: data.checkout_url ?? null,
      language: null,
      total: total.amount,
      currency,
      abandonedAt: Number.isNaN(eventTime) ? now : new Date(eventTime),
    },
    now,
  );
}
