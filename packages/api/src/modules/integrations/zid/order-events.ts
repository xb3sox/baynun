/**
 * Zid order webhooks that send WhatsApp event templates (#633), as Salla's
 * (#532): `order.create` (new order) and `order.status.update` into
 * delivery (order shipped). Store webhooks are registered per store; the
 * webhook router checks their Basic auth and finds the workspace connected
 * to the store; this module reads the order and hands it to the WhatsApp
 * event dispatcher. The order itself is not kept here: only the filled
 * template (as the WhatsApp message) and the send log row.
 */
import * as z from "zod";

import { and, eq, ne } from "@workspace/db";
import { whatsappEventSend } from "@workspace/db/schema";
import { toAsciiDigits } from "@workspace/shared/visitor-details";

import {
  dispatchWhatsAppEvent,
  internationalPhone,
} from "../../whatsapp/event-templates";
import { formatAmount, httpsUrl } from "../salla/order-events";

import type { AuditTx } from "../../audit/service";
import type {
  WhatsAppEventOutcome,
  WhatsAppEventValues,
} from "../../whatsapp/event-templates";
import type { ZID_ORDER_EVENTS } from "./service";
import type { WhatsAppEvent } from "@workspace/shared/constants";

export type ZidOrderEventName = (typeof ZID_ORDER_EVENTS)[number];

/** The order status that is "shipped" (Zid spells it both ways). */
const SHIPPED_STATUS = "indelivery";

const text = z.string().nullable().optional().catch(null);
const idSchema = z.union([z.number(), z.string().min(1)]).transform(String);
const optional = <T extends z.ZodType>(schema: T) =>
  schema.nullable().optional().catch(null);

export const zidOrderSchema = z
  .object({
    id: idSchema,
    store_id: optional(idSchema),
    order_url: text,
    currency_code: text,
    order_total: optional(z.union([z.number(), z.string()])),
    language: text,
    order_status: optional(z.object({ code: text }).loose()),
    customer: optional(
      z
        .object({
          name: text,
          mobile: optional(z.union([z.number(), z.string()])),
        })
        .loose(),
    ),
    shipping: optional(
      z
        .object({
          method: optional(
            z
              .object({
                tracking: optional(
                  z.object({ number: text, url: text }).loose(),
                ),
              })
              .loose(),
          ),
        })
        .loose(),
    ),
  })
  .loose();

export type ZidOrder = z.infer<typeof zidOrderSchema>;

export interface ZidOrderEvent {
  event: ZidOrderEventName;
  whatsAppEvent: WhatsAppEvent;
  storeId: string;
  order: ZidOrder;
}

/**
 * The order event of a store webhook (the body is the order; the event and
 * store ride on the URL); null for anything else, including a status change
 * other than into delivery and an order of another store.
 */
export function parseZidOrderEvent(
  event: string,
  storeId: string,
  payload: unknown,
): ZidOrderEvent | null {
  if (event !== "order.create" && event !== "order.status.update") {
    return null;
  }
  const parsed = zidOrderSchema.safeParse(payload);
  if (!parsed.success) return null;
  const order = parsed.data;
  if (order.store_id && order.store_id !== storeId) return null;
  if (event === "order.create") {
    return { event, whatsAppEvent: "order_created", storeId, order };
  }
  const status = order.order_status?.code?.toLowerCase();
  if (status !== SHIPPED_STATUS) return null;
  return { event, whatsAppEvent: "order_fulfilled", storeId, order };
}

/**
 * The send-log key of one order event: `zid:<store>:<event>:<order>`. An
 * order is notified as shipped once, however often it re-enters delivery.
 */
export function zidOrderEventKey({
  event,
  storeId,
  order,
}: ZidOrderEvent): string {
  return `zid:${storeId}:${event}:${order.id}`;
}

/**
 * The buyer's phone as E.164, or null. Zid sends it international, with or
 * without `+`/`00`; a number with a trunk `0` or too short to carry a
 * country code is ambiguous and never messaged (no country is guessed).
 */
export function zidOrderPhone(order: ZidOrder): string | null {
  const written = toAsciiDigits(String(order.customer?.mobile ?? ""))
    .replace(/[\s().-]/g, "")
    .trim();
  if (written.startsWith("+") || written.startsWith("00")) {
    return internationalPhone(written);
  }
  return /^[1-9]\d{10,14}$/.test(written)
    ? internationalPhone(`+${written}`)
    : null;
}

const first = (...values: (string | null | undefined)[]) =>
  values.find((value) => value?.trim()) ?? null;

/** The values a template mapped to the order event can use. */
export function zidOrderValues(
  order: ZidOrder,
  contactName: string | null,
): WhatsAppEventValues {
  const total = Number(order.order_total ?? Number.NaN);
  const tracking = order.shipping?.method?.tracking;
  return {
    customer_name: first(order.customer?.name, contactName),
    order_number: `#${order.id}`,
    order_total:
      Number.isFinite(total) && order.currency_code
        ? `${formatAmount(total)} ${order.currency_code}`
        : null,
    order_status_url: httpsUrl(order.order_url),
    tracking_number: first(tracking?.number),
    tracking_url: httpsUrl(tracking?.url),
  };
}

/**
 * Sends the template the workspace mapped to this order event, if any, in
 * the caller's transaction (the one holding the store's marker). An event a
 * former owner of the store already handled is `repeated`: Zid retries one
 * it got no answer for, also after the store moved to another workspace.
 */
export async function dispatchZidOrderEvent(
  tx: AuditTx,
  workspaceId: string,
  orderEvent: ZidOrderEvent,
): Promise<WhatsAppEventOutcome> {
  const { order } = orderEvent;
  const eventKey = zidOrderEventKey(orderEvent);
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
    event: orderEvent.whatsAppEvent,
    eventKey,
    target: { phone: zidOrderPhone(order) },
    language: first(order.language),
    values: ({ contactName }) => zidOrderValues(order, contactName),
  });
}
