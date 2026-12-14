/**
 * Salla order webhooks that send WhatsApp event templates (#532):
 * `order.created` (new order) and `order.shipment.created` (order shipped,
 * with its tracking). Salla sends them to every store the app is installed
 * on; the webhook router verifies the signature and finds the workspace
 * connected to the store; this module reads the order and hands it to the
 * WhatsApp event dispatcher, as a Shopify order. The order itself is not
 * kept here: only the filled template (as the WhatsApp message) and the
 * send log row (`order.created` is also kept as a store event, #99).
 */
import * as z from "zod";

import { and, eq, ne } from "@workspace/db";
import { whatsappEventSend } from "@workspace/db/schema";
import { toAsciiDigits } from "@workspace/shared/visitor-details";

import {
  dispatchWhatsAppEvent,
  internationalPhone,
} from "../../whatsapp/event-templates";
import { canonicalPhone } from "./events";

import type { AuditTx } from "../../audit/service";
import type {
  WhatsAppEventOutcome,
  WhatsAppEventValues,
} from "../../whatsapp/event-templates";
import type { WhatsAppEvent } from "@workspace/shared/constants";

/** Webhook events that are order events, and the event each one is. */
export const SALLA_ORDER_EVENTS = {
  "order.created": "order_created",
  "order.shipment.created": "order_fulfilled",
} as const satisfies Record<string, WhatsAppEvent>;

export type SallaOrderEventName = keyof typeof SALLA_ORDER_EVENTS;

export function isSallaOrderEventName(
  event: string,
): event is SallaOrderEventName {
  return Object.hasOwn(SALLA_ORDER_EVENTS, event);
}

const text = z.string().nullable().optional().catch(null);
const idSchema = z.union([z.number(), z.string().min(1)]).transform(String);
const optional = <T extends z.ZodType>(schema: T) =>
  schema.nullable().optional().catch(null);

const shipmentSchema = z
  .object({
    id: optional(idSchema),
    tracking_number: text,
    tracking_link: text,
  })
  .loose();

export const sallaOrderSchema = z
  .object({
    id: idSchema,
    reference_id: optional(idSchema),
    currency: text,
    urls: optional(z.object({ customer: text }).loose()),
    amounts: optional(
      z
        .object({
          total: optional(
            z.object({ amount: z.coerce.number(), currency: text }).loose(),
          ),
        })
        .loose(),
    ),
    customer: optional(
      z
        .object({
          first_name: text,
          name: text,
          mobile: optional(z.union([z.number(), z.string()])),
          mobile_code: optional(
            z.union([z.string(), z.number()]).transform(String),
          ),
        })
        .loose(),
    ),
    shipping: optional(
      z.object({ shipment: optional(shipmentSchema) }).loose(),
    ),
    shipments: optional(z.array(shipmentSchema)),
  })
  .loose();

export type SallaOrder = z.infer<typeof sallaOrderSchema>;

const webhookSchema = z
  .object({ event: z.string(), merchant: idSchema, data: z.unknown() })
  .loose();

export interface SallaOrderEvent {
  event: SallaOrderEventName;
  merchantId: string;
  order: SallaOrder;
}

type SallaShipment = z.infer<typeof shipmentSchema>;

/**
 * The shipment an `order.shipment.created` is about: Salla's current one
 * (`shipping.shipment`), as listed in `shipments` when it is, else the
 * latest listed. Null when the order has none.
 */
export function sallaOrderShipment(order: SallaOrder): SallaShipment | null {
  const current = order.shipping?.shipment ?? null;
  if (current?.id) {
    return order.shipments?.find((s) => s.id === current.id) ?? current;
  }
  return order.shipments?.at(-1) ?? current;
}

/**
 * The send-log key of one order event: `salla:<merchant>:<event>:<order>`,
 * and for a shipment `:<shipment>` too (Salla sends one per shipment).
 */
export function sallaOrderEventKey({
  event,
  merchantId,
  order,
}: SallaOrderEvent): string {
  const key = `salla:${merchantId}:${event}:${order.id}`;
  if (event !== "order.shipment.created") return key;
  const shipmentId = sallaOrderShipment(order)?.id;
  return shipmentId ? `${key}:${shipmentId}` : key;
}

/** The order event of a webhook payload; null for anything else. */
export function parseSallaOrderEvent(payload: unknown): SallaOrderEvent | null {
  const parsed = webhookSchema.safeParse(payload);
  if (!parsed.success || !isSallaOrderEventName(parsed.data.event)) {
    return null;
  }
  const order = sallaOrderSchema.safeParse(parsed.data.data);
  if (!order.success) return null;
  return {
    event: parsed.data.event,
    merchantId: parsed.data.merchant,
    order: order.data,
  };
}

/**
 * The buyer's phone as E.164, or null. Salla sends the national number with
 * its `mobile_code`; a number with neither a code nor a `+`/`00` prefix is
 * ambiguous and never messaged (no country is guessed).
 */
export function sallaOrderPhone(order: SallaOrder): string | null {
  return sallaCustomerPhone(order.customer);
}

/** A Salla customer's phone as E.164, or null (see `sallaOrderPhone`). */
export function sallaCustomerPhone(
  customer:
    | {
        mobile?: string | number | null;
        mobile_code?: string | null;
      }
    | null
    | undefined,
): string | null {
  const written = toAsciiDigits(String(customer?.mobile ?? "")).trim();
  const hasCode =
    /\d/.test(customer?.mobile_code ?? "") ||
    written.startsWith("+") ||
    written.startsWith("00");
  if (!hasCode) return null;
  const canonical = canonicalPhone(written, customer?.mobile_code);
  return canonical ? internationalPhone(`+${canonical}`) : null;
}

const first = (...values: (string | null | undefined)[]) =>
  values.find((value) => value?.trim()) ?? null;

export function httpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** `230.5` as `230.50`; an amount with more decimals (KWD) as sent. */
export function formatAmount(amount: number): string {
  return Number.isInteger(Math.round(amount * 100 * 1e6) / 1e6)
    ? amount.toFixed(2)
    : String(amount);
}

/** The values a template mapped to the order event can use. */
export function sallaOrderValues(
  order: SallaOrder,
  contactName: string | null,
): WhatsAppEventValues {
  const total = order.amounts?.total;
  const currency = first(total?.currency, order.currency);
  // Number and link of the one shipment just created, never mixed.
  const shipment = sallaOrderShipment(order);
  const current = order.shipping?.shipment;
  const links = [
    shipment?.tracking_link,
    current?.id && current.id === shipment?.id ? current.tracking_link : null,
  ];
  return {
    customer_name: first(
      order.customer?.first_name,
      order.customer?.name,
      contactName,
    ),
    // The number the customer sees (Salla's `reference_id`).
    order_number: `#${order.reference_id ?? order.id}`,
    order_total:
      total && Number.isFinite(total.amount) && currency
        ? `${formatAmount(total.amount)} ${currency}`
        : null,
    order_status_url: httpsUrl(order.urls?.customer),
    tracking_number: first(shipment?.tracking_number),
    tracking_url: links.map(httpsUrl).find(Boolean) ?? null,
  };
}

/**
 * Sends the template the workspace mapped to this order event, if any, in
 * the caller's transaction (the one holding the store's marker). An event a
 * former owner of the store already handled is `repeated`: Salla retries
 * one it got no answer for, also after the store moved to another
 * workspace.
 */
export async function dispatchSallaOrderEvent(
  tx: AuditTx,
  workspaceId: string,
  orderEvent: SallaOrderEvent,
): Promise<WhatsAppEventOutcome> {
  const { event, order } = orderEvent;
  const eventKey = sallaOrderEventKey(orderEvent);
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
    event: SALLA_ORDER_EVENTS[event],
    eventKey,
    target: { phone: sallaOrderPhone(order) },
    language: null,
    values: ({ contactName }) => sallaOrderValues(order, contactName),
  });
}
