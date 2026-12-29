import * as z from "zod";

import { and, desc, eq, or, sql } from "@workspace/db";
import { sallaStoreEvent } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { toAsciiDigits } from "@workspace/shared/visitor-details";

import type { AuditTx } from "../../audit/service";
import type { SQL } from "@workspace/db";

/**
 * Store webhooks kept for the workspace (issue #99): `order.created` and
 * `abandoned.cart` (and its `.update`). Only a summary is stored: the
 * order or cart, its total and item count, and how to reach the customer.
 * Addresses, payment details and the raw payload never are.
 */

export type SallaStoreEventType = "order_created" | "cart_abandoned";

const EVENT_TYPES: Record<string, SallaStoreEventType> = {
  "order.created": "order_created",
  "abandoned.cart": "cart_abandoned",
  "abandoned.cart.update": "cart_abandoned",
};

export function isSallaStoreEventName(event: string): boolean {
  return Object.hasOwn(EVENT_TYPES, event);
}

export interface SallaStoreEventRecord {
  type: SallaStoreEventType;
  merchantId: string;
  resourceId: string;
  reference: string | null;
  status: string | null;
  total: number | null;
  currency: string | null;
  itemCount: number | null;
  customerName: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  checkoutUrl: string | null;
  occurredAt: Date;
}

const idSchema = z.union([z.number(), z.string().min(1)]).transform(String);
const optionalText = z.string().nullable().optional().catch(null);
const amountSchema = z
  .union([
    z.number(),
    z.object({ amount: z.coerce.number(), currency: optionalText }).loose(),
  ])
  .nullable()
  .optional()
  .catch(null);

const payloadSchema = z
  .object({
    event: z.string(),
    merchant: idSchema,
    created_at: optionalText,
    data: z
      .object({
        id: idSchema,
        reference_id: idSchema.nullable().optional().catch(null),
        status: z
          .object({ slug: optionalText })
          .loose()
          .nullable()
          .optional()
          .catch(null),
        amounts: z
          .object({ total: amountSchema })
          .loose()
          .nullable()
          .optional()
          .catch(null),
        total: amountSchema,
        currency: optionalText,
        checkout_url: optionalText,
        customer: z
          .object({
            name: optionalText,
            first_name: optionalText,
            last_name: optionalText,
            mobile: z
              .union([z.number(), z.string()])
              .nullable()
              .optional()
              .catch(null),
            mobile_code: optionalText,
            email: optionalText,
          })
          .loose()
          .nullable()
          .optional()
          .catch(null),
        items: z
          .array(
            z
              .object({
                quantity: z.coerce.number().nullable().optional().catch(null),
              })
              .loose(),
          )
          .nullable()
          .optional()
          .catch(null),
      })
      .loose(),
  })
  .loose();

const MAX_TEXT = 200;
const MAX_URL = 2048;

function cap(value: string | null | undefined, max = MAX_TEXT): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/** Most items one order or cart is counted with (the column is an integer). */
const MAX_ITEM_COUNT = 1_000_000;
/** `total` is numeric(14, 2): its absolute value stays below 10^12. */
const MAX_TOTAL = 1e12;
/** Below this, rounding to cents cannot reach 10^12. */
const LAST_SAFE_TOTAL = 999_999_999_999.99;

/**
 * The amount as Salla sent it, or null when the column cannot hold it.
 * Postgres rounds its decimal text to cents (half away from zero), so only
 * 999999999999.99… can round up to 10^12; that is decided on the same text
 * (floating-point cents would round 1.005 down to 1.00).
 */
function storableTotal(amount: number | null): number | null {
  if (amount === null || !Number.isFinite(amount)) return null;
  const size = Math.abs(amount);
  if (size >= MAX_TOTAL) return null;
  if (size < LAST_SAFE_TOTAL) return amount;
  const thousandths = String(size).split(".")[1]?.[2] ?? "0";
  return thousandths < "5" ? amount : null;
}

/** Whole items: quantities sold by weight (1.5 kg) round, the sum is capped. */
function countItems(items: { quantity?: number | null }[]): number {
  const total = items.reduce((sum, item) => {
    const quantity = item.quantity ?? 1;
    return sum + (Number.isFinite(quantity) ? Math.max(0, quantity) : 0);
  }, 0);
  return Math.min(MAX_ITEM_COUNT, Math.round(total));
}

/** A number without a country code is read as Saudi (Salla's home). */
export const DEFAULT_COUNTRY_CODE = "966";
/**
 * Calling codes of the region's stores and customers, to tell where an
 * international number's national part (and its trunk 0) begins.
 */
export const COUNTRY_CODES = [
  "966",
  "971",
  "965",
  "974",
  "973",
  "968",
  "962",
  "964",
  "961",
  "963",
  "967",
  "970",
  "212",
  "213",
  "216",
  "218",
  "249",
  "20",
];
/** Fewest national digits a number written with its code has. */
const MIN_NATIONAL_DIGITS = 8;
const MAX_PHONE_DIGITS = 20;

/**
 * One phone number written one way: its country code, then the national
 * number without its trunk 0. `+9660551234567`, `00966 55 123 4567`,
 * `0551234567` and `551234567` (Saudi by default) all read
 * `966551234567`. `countryCode` is Salla's `mobile_code` for a local
 * number. Store events keep this form and a contact erase compares it for
 * equality, so two numbers never match by their ending alone.
 */
export function canonicalPhone(
  raw: string | number | null | undefined,
  countryCode?: string | null,
): string | null {
  const written = toAsciiDigits(String(raw ?? "")).trim();
  let digits = written.replace(/\D/g, "");
  if (!digits) return null;
  const code = (countryCode ?? "").replace(/\D/g, "") || DEFAULT_COUNTRY_CODE;
  const isInternational = written.startsWith("+") || digits.startsWith("00");
  if (digits.startsWith("00")) digits = digits.slice(2);

  const writtenCode = isInternational
    ? [code, ...COUNTRY_CODES].find((known) => digits.startsWith(known))
    : // A local number never starts with its own country code.
      digits.startsWith(code) &&
        digits.length >= code.length + MIN_NATIONAL_DIGITS
      ? code
      : undefined;
  if (isInternational && !writtenCode) {
    // Another region's number: kept as written.
    return digits.slice(0, MAX_PHONE_DIGITS) || null;
  }
  const national = (
    writtenCode ? digits.slice(writtenCode.length) : digits
  ).replace(/^0+/, "");
  if (!national) return null;
  return `${writtenCode ?? code}${national}`.slice(0, MAX_PHONE_DIGITS);
}

function httpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString().slice(0, MAX_URL) : null;
  } catch {
    return null;
  }
}

function amountOf(value: z.infer<typeof amountSchema>): {
  amount: number | null;
  currency: string | null;
} {
  if (typeof value === "number") return { amount: value, currency: null };
  return { amount: value?.amount ?? null, currency: value?.currency ?? null };
}

/** A store webhook as the row to keep, or null for any other event. */
export function parseSallaStoreEvent(
  payload: unknown,
  now: Date = new Date(),
): SallaStoreEventRecord | null {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) return null;
  const type = EVENT_TYPES[parsed.data.event];
  if (!type) return null;
  const { data } = parsed.data;

  const total = amountOf(data.amounts?.total ?? data.total);
  const customer = data.customer;
  const name =
    customer?.name ??
    [customer?.first_name, customer?.last_name].filter(Boolean).join(" ");
  const email = cap(customer?.email, 254)?.toLowerCase() ?? null;
  const items = data.items ?? null;
  const eventTime = parsed.data.created_at
    ? Date.parse(parsed.data.created_at)
    : Number.NaN;

  return {
    type,
    merchantId: parsed.data.merchant,
    resourceId: data.id,
    reference: type === "order_created" ? (data.reference_id ?? null) : null,
    status: type === "order_created" ? cap(data.status?.slug, 64) : null,
    // A total the column cannot hold is dropped, never a failed write.
    total: storableTotal(total.amount),
    currency: cap(total.currency ?? data.currency, 8),
    itemCount: items ? countItems(items) : null,
    customerName: cap(name),
    customerPhone: canonicalPhone(customer?.mobile, customer?.mobile_code),
    customerEmail: email?.includes("@") ? email : null,
    checkoutUrl: type === "cart_abandoned" ? httpsUrl(data.checkout_url) : null,
    occurredAt: Number.isNaN(eventTime) ? now : new Date(eventTime),
  };
}

/**
 * Keeps one event for each workspace connected to its store. A repeated
 * delivery (Salla retries, or a cart updated again) updates the same row,
 * and only with a newer or equal event time, so a late retry never
 * overwrites a newer cart. Runs in the transaction that found the
 * workspaces (holding their store marker), so a store removed meanwhile
 * keeps nothing.
 */
export async function storeSallaStoreEvent(
  tx: AuditTx,
  workspaceIds: readonly string[],
  record: SallaStoreEventRecord,
): Promise<void> {
  if (workspaceIds.length === 0) return;
  const { type, resourceId, merchantId, ...summary } = record;
  await tx
    .insert(sallaStoreEvent)
    .values(
      workspaceIds.map((workspaceId) => ({
        workspaceId,
        type,
        resourceId,
        merchantId,
        ...summary,
      })),
    )
    .onConflictDoUpdate({
      target: [
        sallaStoreEvent.workspaceId,
        sallaStoreEvent.type,
        sallaStoreEvent.resourceId,
      ],
      set: { merchantId, ...summary },
      setWhere: sql`excluded.occurred_at >= ${sallaStoreEvent.occurredAt}`,
    });
}

export const SALLA_EVENTS_PAGE_SIZE = 50;

/** The workspace's latest store events, newest first. */
export async function listSallaStoreEvents(
  workspaceId: string,
  options: { type?: SallaStoreEventType; limit?: number } = {},
) {
  return db
    .select({
      id: sallaStoreEvent.id,
      type: sallaStoreEvent.type,
      resourceId: sallaStoreEvent.resourceId,
      reference: sallaStoreEvent.reference,
      status: sallaStoreEvent.status,
      total: sallaStoreEvent.total,
      currency: sallaStoreEvent.currency,
      itemCount: sallaStoreEvent.itemCount,
      customerName: sallaStoreEvent.customerName,
      customerPhone: sallaStoreEvent.customerPhone,
      customerEmail: sallaStoreEvent.customerEmail,
      checkoutUrl: sallaStoreEvent.checkoutUrl,
      occurredAt: sallaStoreEvent.occurredAt,
    })
    .from(sallaStoreEvent)
    .where(
      and(
        eq(sallaStoreEvent.workspaceId, workspaceId),
        options.type ? eq(sallaStoreEvent.type, options.type) : undefined,
      ),
    )
    .orderBy(desc(sallaStoreEvent.occurredAt), desc(sallaStoreEvent.id))
    .limit(options.limit ?? SALLA_EVENTS_PAGE_SIZE);
}

/**
 * The store events that name a contact: the same email, or the same phone
 * (both in canonicalPhone's form, compared for equality). Used by the
 * contact erase; null when the contact has neither.
 */
export function sallaEventsOfContact(contact: {
  phone: string | null;
  email: string | null;
}): SQL | null {
  const phone = canonicalPhone(contact.phone);
  const email = contact.email?.trim().toLowerCase() || null;
  const matches = [
    phone ? eq(sallaStoreEvent.customerPhone, phone) : undefined,
    email ? eq(sallaStoreEvent.customerEmail, email) : undefined,
  ].filter((condition): condition is SQL => condition !== undefined);
  return matches.length > 0 ? (or(...matches) ?? null) : null;
}
