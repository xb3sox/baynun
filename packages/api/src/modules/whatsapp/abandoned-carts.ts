/**
 * Abandoned-cart recovery on WhatsApp (#535).
 *
 * A store's abandoned checkout (Shopify `checkouts/*`, Salla
 * `abandoned.cart*`) is recorded for a workspace that mapped
 * `cart_abandoned` to a template, one row per cart (`recordAbandonedCart`).
 * Once the owner's delay has passed since the buyer's last activity,
 * `processDueAbandonedCarts` (the worker's pass; tests give it `now`) hands
 * the cart to the WhatsApp event dispatcher, which messages opted-in
 * customers only and logs the send once. An order of the cart
 * (`recordCartOrder`) before the reminder cancels it (`ordered`); after it,
 * the order is `recovered`, with its total, per store. Each cart gets at
 * most one reminder: a resolved cart is never pending again.
 */
import * as z from "zod";

import { and, desc, eq, inArray, ne, or, sql } from "@workspace/db";
import {
  abandonedCart,
  abandonedCartSetting,
  channelConnection,
  shopifyConnection,
  whatsappEventTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { ABANDONED_CART_DELAY } from "@workspace/shared/constants";

import { recordAuditEvent } from "../audit/service";
import { findSallaMerchantOwners } from "../integrations/salla/connection";
import { formatAmount } from "../integrations/salla/order-events";
import {
  couldMention,
  mentions,
  phoneField,
} from "../privacy/contact-identifiers";
import { dispatchWhatsAppEvent } from "./event-templates";

import type { AuditTx } from "../audit/service";
import type { ContactIdentifier } from "../privacy/contact-identifiers";
import type { TemplateActor } from "./templates";
import type { AbandonedCartPlatform } from "@workspace/shared/constants";

/** A due cart older than this past its delay is dropped, never sent late. */
export const ABANDONED_CART_MAX_LATENESS_MS = 48 * 60 * 60 * 1000;
const PASS_LIMIT = 50;
const MAX_TEXT = 200;
const MAX_URL = 2048;

export const abandonedCartSettingsSchema = z.object({
  delayMinutes: z
    .number()
    .int()
    .min(ABANDONED_CART_DELAY.minMinutes)
    .max(ABANDONED_CART_DELAY.maxMinutes),
});

export interface AbandonedCartInput {
  platform: AbandonedCartPlatform;
  /** `<shop>.myshopify.com`, or the Salla merchant id. */
  store: string;
  cartId: string;
  /** The buyer's own phone, E.164; null when there is none. */
  phone: string | null;
  customerName: string | null;
  /** An https link back to the cart; others are dropped. */
  cartUrl: string | null;
  language: string | null;
  total: number | null;
  currency: string | null;
  /** The buyer's last activity on the cart. */
  abandonedAt: Date;
}

export interface CartOrderInput {
  platform: AbandonedCartPlatform;
  store: string;
  cartId: string;
  orderId: string | null;
  total: number | null;
  currency: string | null;
}

/** What a resolved cart keeps of the buyer: nothing. */
const CLEARED = { phone: null, customerName: null, cartUrl: null } as const;

/** The send-log key of a cart's reminder: `<platform>:<store>:cart:<id>`. */
export function abandonedCartEventKey(
  platform: AbandonedCartPlatform,
  store: string,
  cartId: string,
): string {
  return `${platform}:${store}:cart:${cartId}`;
}

function cap(value: string | null | undefined, max = MAX_TEXT) {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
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

/** A total the numeric(14, 2) columns can hold, else null. */
function storable(amount: number | null): number | null {
  return amount !== null && Number.isFinite(amount) && Math.abs(amount) < 1e11
    ? amount
    : null;
}

/** Whether the workspace sends a template on abandoned carts. */
async function isRecoveryOn(tx: AuditTx, workspaceId: string) {
  const [row] = await tx
    .select({ id: whatsappEventTemplate.id })
    .from(whatsappEventTemplate)
    .innerJoin(
      channelConnection,
      and(
        eq(channelConnection.id, whatsappEventTemplate.connectionId),
        eq(channelConnection.workspaceId, workspaceId),
      ),
    )
    .where(
      and(
        eq(whatsappEventTemplate.workspaceId, workspaceId),
        eq(whatsappEventTemplate.event, "cart_abandoned"),
        eq(whatsappEventTemplate.enabled, true),
        ne(channelConnection.status, "disabled"),
      ),
    )
    .limit(1);
  return Boolean(row);
}

const sameCart = (
  workspaceId: string,
  cart: { platform: AbandonedCartPlatform; store: string; cartId: string },
) =>
  and(
    eq(abandonedCart.workspaceId, workspaceId),
    eq(abandonedCart.platform, cart.platform),
    eq(abandonedCart.store, cart.store),
    eq(abandonedCart.cartId, cart.cartId),
  );

/**
 * Holds one cart of one workspace for the rest of the transaction: a
 * cart's webhook and its order's arrive together, and the second must see
 * the first's row (an insert it cannot see would drop the order).
 */
async function lockCart(
  tx: AuditTx,
  workspaceId: string,
  cart: { platform: AbandonedCartPlatform; store: string; cartId: string },
) {
  const key = `abandoned-cart:${workspaceId}:${cart.platform}:${cart.store}:${cart.cartId}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
}

/**
 * Records (or refreshes) an abandoned cart for a workspace with recovery
 * on, in the caller's transaction (the one holding the store's owner). A
 * newer activity moves the reminder later; a retry or an older update
 * changes nothing, and a resolved cart is never pending again. Returns
 * whether the workspace keeps carts.
 */
export async function recordAbandonedCart(
  tx: AuditTx,
  workspaceId: string,
  cart: AbandonedCartInput,
  now: Date = new Date(),
): Promise<boolean> {
  if (!(await isRecoveryOn(tx, workspaceId))) return false;
  await lockCart(tx, workspaceId, cart);
  // A clock ahead of ours never delays the reminder past the owner's delay.
  const abandonedAt =
    cart.abandonedAt.getTime() > now.getTime() ? now : cart.abandonedAt;
  const values = {
    phone: cart.phone,
    customerName: cap(cart.customerName),
    cartUrl: httpsUrl(cart.cartUrl),
    language: cap(cart.language, 16),
    total: storable(cart.total),
    currency: cap(cart.currency, 8),
    abandonedAt,
  };
  await tx
    .insert(abandonedCart)
    .values({
      workspaceId,
      platform: cart.platform,
      store: cart.store,
      cartId: cart.cartId,
      ...values,
    })
    .onConflictDoUpdate({
      target: [
        abandonedCart.workspaceId,
        abandonedCart.platform,
        abandonedCart.store,
        abandonedCart.cartId,
      ],
      set: values,
      setWhere: sql`${abandonedCart.status} = 'pending' and excluded.abandoned_at >= ${abandonedCart.abandonedAt}`,
    });
  return true;
}

/**
 * The cart was bought: `ordered` before any reminder (none is sent),
 * `recovered` after one. The order's id and total fill in once (a
 * completed checkout, then its order). An order of a cart not seen yet
 * is kept as `ordered`, so a late abandoned-cart webhook starts nothing.
 */
export async function recordCartOrder(
  tx: AuditTx,
  workspaceId: string,
  order: CartOrderInput,
  now: Date = new Date(),
): Promise<void> {
  const orderValues = {
    orderId: cap(order.orderId, 64),
    orderTotal: storable(order.total),
    orderCurrency: cap(order.currency, 8),
  };
  await lockCart(tx, workspaceId, order);
  const updated = await tx
    .update(abandonedCart)
    .set({
      ...CLEARED,
      status: sql`case ${abandonedCart.status} when 'reminded' then 'recovered'::abandoned_cart_status when 'pending' then 'ordered'::abandoned_cart_status else ${abandonedCart.status} end`,
      orderId: sql`coalesce(${abandonedCart.orderId}, ${orderValues.orderId})`,
      orderTotal: sql`case when ${abandonedCart.orderId} is null and ${orderValues.orderTotal}::numeric is not null then ${orderValues.orderTotal}::numeric else ${abandonedCart.orderTotal} end`,
      orderCurrency: sql`case when ${abandonedCart.orderId} is null and ${orderValues.orderCurrency}::text is not null then ${orderValues.orderCurrency}::text else ${abandonedCart.orderCurrency} end`,
      orderedAt: sql`coalesce(${abandonedCart.orderedAt}, ${now.toISOString()}::timestamptz)`,
    })
    .where(
      and(
        sameCart(workspaceId, order),
        or(
          inArray(abandonedCart.status, ["pending", "reminded"]),
          sql`${abandonedCart.orderId} is null`,
        ),
      ),
    )
    .returning({ id: abandonedCart.id });
  if (updated.length > 0 || !(await isRecoveryOn(tx, workspaceId))) return;
  await tx
    .insert(abandonedCart)
    .values({
      workspaceId,
      platform: order.platform,
      store: order.store,
      cartId: order.cartId,
      status: "ordered",
      reason: "order_first",
      abandonedAt: now,
      orderedAt: now,
      ...orderValues,
    })
    .onConflictDoNothing();
}

export interface AbandonedCartPassResult {
  reminded: number;
  skipped: number;
}

/**
 * Sends the reminder of carts whose delay has passed by `now`, one cart per
 * transaction, each locked (`skip locked`), so several workers never send
 * one twice and an order arriving meanwhile waits and sees the outcome.
 * A cart due longer than `ABANDONED_CART_MAX_LATENESS_MS` (the worker was
 * down) is `skipped` as `expired`. Either way the buyer's details go.
 */
export async function processDueAbandonedCarts(
  options: { now?: Date; workspaceId?: string; limit?: number } = {},
): Promise<AbandonedCartPassResult> {
  const now = options.now ?? new Date();
  const result: AbandonedCartPassResult = { reminded: 0, skipped: 0 };
  const dueAt = sql`${abandonedCart.abandonedAt} + make_interval(mins => coalesce(${abandonedCartSetting.delayMinutes}, ${ABANDONED_CART_DELAY.defaultMinutes}))`;
  for (let i = 0; i < (options.limit ?? PASS_LIMIT); i += 1) {
    const handled = await db.transaction(async (tx) => {
      const [cart] = await tx
        .select({
          row: abandonedCart,
          // Due longer than the lateness bound: the worker was down.
          expired: sql<boolean>`${dueAt} + make_interval(secs => ${ABANDONED_CART_MAX_LATENESS_MS / 1000}) < ${now.toISOString()}::timestamptz`,
        })
        .from(abandonedCart)
        .leftJoin(
          abandonedCartSetting,
          eq(abandonedCartSetting.workspaceId, abandonedCart.workspaceId),
        )
        .where(
          and(
            eq(abandonedCart.status, "pending"),
            sql`${dueAt} <= ${now.toISOString()}::timestamptz`,
            options.workspaceId
              ? eq(abandonedCart.workspaceId, options.workspaceId)
              : undefined,
          ),
        )
        .orderBy(abandonedCart.abandonedAt)
        .limit(1)
        .for("update", { of: abandonedCart, skipLocked: true });
      if (!cart) return false;
      const { row } = cart;
      const resolve = async (
        status: "reminded" | "skipped",
        reason: string | null,
      ) => {
        await tx
          .update(abandonedCart)
          .set({
            ...CLEARED,
            status,
            reason,
            remindedAt: status === "reminded" ? now : null,
          })
          .where(eq(abandonedCart.id, row.id));
        result[status] += 1;
      };

      if (cart.expired) {
        await resolve("skipped", "expired");
        return true;
      }
      // The store was disconnected (or moved) since: its buyers are not
      // this workspace's to remind any more.
      if (!(await ownsStore(tx, row.workspaceId, row.platform, row.store))) {
        await resolve("skipped", "store_disconnected");
        return true;
      }
      const outcome = await dispatchWhatsAppEvent(tx, {
        workspaceId: row.workspaceId,
        event: "cart_abandoned",
        eventKey: abandonedCartEventKey(row.platform, row.store, row.cartId),
        target: { phone: row.phone },
        language: row.language,
        values: ({ contactName }) => ({
          customer_name: row.customerName ?? contactName,
          cart_total:
            row.total !== null && row.currency
              ? `${formatAmount(row.total)} ${row.currency}`
              : null,
          cart_url: row.cartUrl,
        }),
      });
      if (outcome.outcome === "queued") await resolve("reminded", null);
      else {
        await resolve(
          "skipped",
          outcome.outcome === "skipped" ? outcome.reason : outcome.outcome,
        );
      }
      return true;
    });
    if (!handled) break;
  }
  return result;
}

/** Whether the workspace is still connected to the cart's store. */
async function ownsStore(
  tx: AuditTx,
  workspaceId: string,
  platform: AbandonedCartPlatform,
  store: string,
): Promise<boolean> {
  if (platform === "salla") {
    const owners = await findSallaMerchantOwners(tx, store);
    return owners.some((owner) => owner.workspaceId === workspaceId);
  }
  const [row] = await tx
    .select({ workspaceId: shopifyConnection.workspaceId })
    .from(shopifyConnection)
    .where(
      and(
        eq(shopifyConnection.shop, store),
        eq(shopifyConnection.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * A store's data erase (Shopify `shop/redact`): its carts go, in every
 * workspace, except what `keep`'s workspace recorded since it connected
 * the store again. Returns how many went.
 */
export async function eraseStoreCarts(
  platform: AbandonedCartPlatform,
  store: string,
  keep?: { workspaceId: string; since: Date },
): Promise<number> {
  const erased = await db
    .delete(abandonedCart)
    .where(
      and(
        eq(abandonedCart.platform, platform),
        eq(abandonedCart.store, store),
        keep
          ? or(
              ne(abandonedCart.workspaceId, keep.workspaceId),
              sql`${abandonedCart.createdAt} < ${keep.since.toISOString()}::timestamptz`,
            )
          : undefined,
      ),
    )
    .returning({ id: abandonedCart.id });
  return erased.length;
}

/**
 * A customer's erase (Shopify `customers/redact`): their carts still
 * waiting are dropped (`skipped`, `redacted`) with their details, so no
 * reminder goes. Resolved carts hold no details. Returns how many.
 */
export async function redactCustomerCarts(
  platform: AbandonedCartPlatform,
  store: string,
  phone: string,
): Promise<number> {
  const redacted = await db
    .update(abandonedCart)
    .set({ ...CLEARED, status: "skipped", reason: "redacted" })
    .where(
      and(
        eq(abandonedCart.platform, platform),
        eq(abandonedCart.store, store),
        eq(abandonedCart.phone, phone),
        eq(abandonedCart.status, "pending"),
      ),
    )
    .returning({ id: abandonedCart.id });
  return redacted.length;
}

/**
 * A contact's erase in one workspace (issue #1027): the buyer details of the
 * carts with their phone or email go, and a waiting cart sends no reminder.
 * The cart's totals stay for the store's report. Returns how many.
 */
export async function redactContactCarts(
  tx: AuditTx,
  workspaceId: string,
  identifiers: readonly ContactIdentifier[],
): Promise<number> {
  const text = sql<string>`concat_ws(' ', ${phoneField(abandonedCart.phone)}, ${abandonedCart.cartUrl})`;
  // Row locks: the reminder worker holds a cart while it sends.
  const rows = await tx
    .select({ id: abandonedCart.id, text })
    .from(abandonedCart)
    .where(
      and(
        eq(abandonedCart.workspaceId, workspaceId),
        couldMention(text, identifiers),
      ),
    )
    .orderBy(abandonedCart.id)
    .for("update");
  const redacted = await tx
    .update(abandonedCart)
    .set({
      ...CLEARED,
      status: sql`case ${abandonedCart.status} when 'pending' then 'skipped'::abandoned_cart_status else ${abandonedCart.status} end`,
      reason: sql`case ${abandonedCart.status} when 'pending' then 'redacted' else ${abandonedCart.reason} end`,
    })
    .where(
      and(
        eq(abandonedCart.workspaceId, workspaceId),
        inArray(
          abandonedCart.id,
          rows
            .filter((row) => mentions(row.text, identifiers))
            .map((row) => row.id),
        ),
      ),
    )
    .returning({ id: abandonedCart.id });
  return redacted.length;
}

// ---------------------------------------------------------------------------
// Owner settings and the per-store report
// ---------------------------------------------------------------------------

export async function getAbandonedCartSettings(workspaceId: string) {
  const [row] = await db
    .select({ delayMinutes: abandonedCartSetting.delayMinutes })
    .from(abandonedCartSetting)
    .where(eq(abandonedCartSetting.workspaceId, workspaceId))
    .limit(1);
  return {
    delayMinutes: row?.delayMinutes ?? ABANDONED_CART_DELAY.defaultMinutes,
  };
}

export async function saveAbandonedCartSettings(
  actor: TemplateActor,
  input: z.infer<typeof abandonedCartSettingsSchema>,
) {
  return db.transaction(async (tx) => {
    await tx
      .insert(abandonedCartSetting)
      .values({
        workspaceId: actor.workspaceId,
        delayMinutes: input.delayMinutes,
        updatedBy: actor.userId,
      })
      .onConflictDoUpdate({
        target: abandonedCartSetting.workspaceId,
        set: {
          delayMinutes: input.delayMinutes,
          updatedBy: actor.userId,
          updatedAt: sql`now()`,
        },
      });
    await recordAuditEvent(
      {
        workspaceId: actor.workspaceId,
        actorType: "user",
        actorId: actor.userId,
        action: "whatsapp.abandoned_cart_settings_saved",
        resourceType: "organization",
        resourceId: actor.workspaceId,
        ipAddress: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
        diff: { delayMinutes: input.delayMinutes },
      },
      tx,
    );
    return { delayMinutes: input.delayMinutes };
  });
}

export interface AbandonedCartStoreReport {
  platform: AbandonedCartPlatform;
  store: string;
  /** Carts abandoned (an order of a cart never seen abandoned is not one). */
  carts: number;
  reminded: number;
  recovered: number;
  /** Recovered orders' totals, per currency. */
  revenue: { currency: string | null; amount: number }[];
}

/** Recovered orders and revenue per store, newest stores first. */
export async function abandonedCartReport(
  workspaceId: string,
): Promise<AbandonedCartStoreReport[]> {
  const counts = await db
    .select({
      platform: abandonedCart.platform,
      store: abandonedCart.store,
      carts: sql<number>`(count(*) filter (where ${abandonedCart.reason} is distinct from 'order_first'))::int`,
      reminded: sql<number>`(count(*) filter (where ${abandonedCart.status} in ('reminded', 'recovered')))::int`,
      recovered: sql<number>`(count(*) filter (where ${abandonedCart.status} = 'recovered'))::int`,
      latest: sql<string>`max(${abandonedCart.createdAt})`,
    })
    .from(abandonedCart)
    .where(eq(abandonedCart.workspaceId, workspaceId))
    .groupBy(abandonedCart.platform, abandonedCart.store)
    .orderBy(desc(sql`max(${abandonedCart.createdAt})`));
  const revenue = await db
    .select({
      platform: abandonedCart.platform,
      store: abandonedCart.store,
      currency: abandonedCart.orderCurrency,
      amount: sql<string>`coalesce(sum(${abandonedCart.orderTotal}), 0)::text`,
    })
    .from(abandonedCart)
    .where(
      and(
        eq(abandonedCart.workspaceId, workspaceId),
        eq(abandonedCart.status, "recovered"),
      ),
    )
    .groupBy(
      abandonedCart.platform,
      abandonedCart.store,
      abandonedCart.orderCurrency,
    )
    .orderBy(abandonedCart.orderCurrency);
  return counts.map(({ latest: _latest, ...row }) => ({
    ...row,
    revenue: revenue
      .filter((r) => r.platform === row.platform && r.store === row.store)
      .map((r) => ({ currency: r.currency, amount: Number(r.amount) })),
  }));
}
