import { and, count, eq, gt, sql } from "@workspace/db";
import { contact, conversation, message } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getTranslation } from "@workspace/i18n/server";
import { logger } from "@workspace/shared/logger";

import { hasActionIntent } from "../../chat/directives";
import { getZidCredentials, isZidConnected } from "../zid/connection";
import { lookupZidOrder } from "../zid/service";
import { getSallaAccessToken, isSallaConnected } from "./connection";
import { lookupSallaOrder } from "./service";

import type { SallaOrderSummary } from "./service";

/**
 * Deterministic order-status replies (Salla #99, Zid #100). When a visitor
 * asks about an order and the workspace has a store connected, the server
 * answers from the store itself instead of the model, so a status is never
 * invented.
 *
 * The order must match the phone: on WhatsApp the sender's verified number,
 * elsewhere a Saudi mobile the visitor wrote. A mismatch reads exactly like
 * a missing order, so the reply cannot be used to enumerate orders.
 */

/**
 * An explicit order reference: "order no. 12345", "order number 12345",
 * "order #12345", "my order 12345", "طلبي 12345", "طلب رقم 12345",
 * "رقم الطلب 12345", "رقم طلبي 12345". A bare "#12345" or "order 10000
 * units" is not one, so ordinary chat is never hijacked.
 */
const ORDER_RE =
  /(?:\border\s*(?:no\.?|number|#)|\bmy\s+order(?:\s*(?:no\.?|number|#))?|طلبي(?:\s*رقم)?|طلب\s*رقم|رقم\s*(?:الطلب|طلبي))\s*[:：]?\s*#?\s*(\d{5,12})\b/iu;
/** Saudi mobile: 05XXXXXXXX, 5XXXXXXXX, +9665XXXXXXXX, 009665XXXXXXXX. */
const PHONE_RE = /(?:\+|00)?(?:966)?0?(5\d{8})\b/u;

const ARABIC_DIGITS = /[٠-٩۰-۹]/gu;
const toLatinDigits = (text: string) =>
  text.replace(ARABIC_DIGITS, (d) => String((d.codePointAt(0) ?? 0x30) & 0xf));

export interface OrderQuery {
  orderNumber: string;
  phone: string | null;
}

export function extractOrderQuery(text: string): OrderQuery | null {
  const latin = toLatinDigits(text);
  const match = ORDER_RE.exec(latin);
  const order = match?.[1];
  if (!match || !order) return null;
  // Search for the phone outside the matched order reference.
  const rest = `${latin.slice(0, match.index)} ${latin.slice(match.index + match[0].length)}`;
  const phone = PHONE_RE.exec(rest)?.[1];
  return { orderNumber: order, phone: phone ? `0${phone}` : null };
}

/** Store lookups per conversation per hour (stops phone guessing). */
export const ORDER_LOOKUPS_PER_HOUR = 5;
/** Marker on the stored reply of a turn that called the store. */
export const ORDER_LOOKUP_METADATA_KEY = "orderLookup";

export interface OrderStatusReply {
  text: string;
  /** The store was called for this reply (counts toward the hourly cap). */
  lookedUp: boolean;
}

export async function answerOrderStatus(input: {
  workspaceId: string;
  conversationId: string;
  channel: string;
  text: string;
  language: string | undefined;
}): Promise<OrderStatusReply | null> {
  const query = extractOrderQuery(input.text);
  if (!query) return null;
  // "order 12345 is late, I want a human": the handoff path must run.
  if (hasActionIntent(input.text)) return null;
  const lookupOrder = await connectedStoreLookup(
    input.workspaceId,
    input.language,
  );
  if (!lookupOrder) return null;

  // WhatsApp: only the sender's verified number counts, never typed text.
  const phone =
    input.channel === "whatsapp"
      ? await whatsappSenderPhone(input.workspaceId, input.conversationId)
      : query.phone;
  if (!phone && input.channel === "whatsapp") return null;

  const { t } = await getTranslation({
    locale: input.language,
    ns: "common",
  });
  if (!phone) {
    return { text: t("orderStatus.askPhone"), lookedUp: false };
  }
  const notFound = { text: t("orderStatus.notFound"), lookedUp: false };
  if ((await recentLookups(input.conversationId)) >= ORDER_LOOKUPS_PER_HOUR) {
    // Same words as a miss, without calling the store.
    return notFound;
  }

  try {
    const order = await lookupOrder({
      orderNumber: query.orderNumber,
      phone,
    });
    if (!order) return { ...notFound, lookedUp: true };
    const status = order.status ?? t("orderStatus.unknownStatus");
    const text =
      order.total !== null && order.currency
        ? t("orderStatus.foundWithTotal", {
            order: order.referenceId,
            status,
            total: order.total,
            currency: order.currency,
          })
        : t("orderStatus.found", { order: order.referenceId, status });
    return { text, lookedUp: true };
  } catch (error) {
    // Store down or token revoked: let the normal chat turn answer.
    logger.warn(
      {
        workspaceId: input.workspaceId,
        error: error instanceof Error ? error.message : String(error),
      },
      "Store order lookup failed; falling back to the model",
    );
    return null;
  }
}

type OrderLookup = (query: {
  orderNumber: string;
  phone: string;
}) => Promise<SallaOrderSummary | null>;

/**
 * How the workspace's connected store looks up an order: Salla first, then
 * Zid; null when neither is connected.
 */
async function connectedStoreLookup(
  workspaceId: string,
  language: string | undefined,
): Promise<OrderLookup | null> {
  if (await isSallaConnected(workspaceId)) {
    return async (query) =>
      lookupSallaOrder({
        accessToken: await getSallaAccessToken(workspaceId),
        ...query,
      });
  }
  if (await isZidConnected(workspaceId)) {
    return async (query) =>
      lookupZidOrder({
        ...(await getZidCredentials(workspaceId)),
        ...query,
        language: language?.startsWith("ar") ? "ar" : "en",
      });
  }
  return null;
}

async function recentLookups(conversationId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        sql`${message.metadata} ->> ${ORDER_LOOKUP_METADATA_KEY} = 'true'`,
        gt(message.createdAt, sql`now() - interval '1 hour'`),
      ),
    );
  return row?.n ?? 0;
}

async function whatsappSenderPhone(
  workspaceId: string,
  conversationId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ phone: contact.phone })
    .from(conversation)
    .innerJoin(
      contact,
      and(
        eq(contact.id, conversation.contactId),
        eq(contact.workspaceId, workspaceId),
      ),
    )
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  return row?.phone ?? null;
}
