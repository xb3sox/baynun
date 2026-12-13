/**
 * A Shopify shop is connected to at most one workspace (#577). The owner is
 * the shop's `shopify_connection` row (unique per shop and per workspace);
 * the token and shop domain stay in the vault (`integration:shopify:*`).
 *
 * - Connect: the newest authorization takes over. Under the shop's lock,
 *   every other workspace holding the shop is disconnected, with an audit
 *   event (`connected_elsewhere`) in that workspace.
 * - Order events: the owner row is read FOR SHARE in the transaction that
 *   stores the event, so a disconnect waits for an event in flight, and an
 *   event after a disconnect finds no owner and stores nothing.
 * - Disconnects (the dashboard, an uninstall, a shop redact) take the
 *   shop's lock too, and act only on the owner they find under it.
 * - Webhooks never wait for the shop's lock: while a connect or a dashboard
 *   disconnect (which calls Shopify under it) holds it, they get 503 and
 *   Shopify retries them, so none holds a pooled connection meanwhile.
 *
 * Every path takes the shop's lock first, then the connection row, then the
 * vault rows, so none of them can deadlock another.
 */
import { and, eq, like, ne, sql } from "@workspace/db";
import { shopifyConnection, workspaceSecret } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  acquireWorkspaceAuditLocks,
  recordAuditEvent,
} from "../../audit/service";
import { claimTrialIdentity } from "../../billing/trial-identity";
import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
  INTEGRATION_SECRET_PREFIX,
} from "../../tools/secrets-vault";
import {
  isShopifyAppInstalled,
  revokeShopifyAccess,
  SHOPIFY_ACCESS_TOKEN_SECRET,
  SHOPIFY_SHOP_DOMAIN_SECRET,
  shopifyRetryLater,
} from "./service";

import type { AuditTx, RecordAuditEventInput } from "../../audit/service";
import type { SafeHttpDeps } from "../../core/safe-http";

/** Every vault row the Shopify integration owns for a workspace. */
const SHOPIFY_SECRET_PATTERN = `${INTEGRATION_SECRET_PREFIX}shopify:%`;

/** Who disconnected a workspace and why, recorded in that workspace. */
type DisconnectAudit = Pick<
  RecordAuditEventInput,
  "actorType" | "actorId" | "ipAddress" | "userAgent" | "diff"
>;

/** How Shopify is reached; tests pass a fake. */
export interface ShopifyHttpDeps {
  safeHttpDeps?: SafeHttpDeps;
}

export interface ConnectShopifyShopInput {
  workspaceId: string;
  userId: string;
  /** Normalized `<store>.myshopify.com`, verified by the OAuth callback. */
  shop: string;
  accessToken: string;
  /**
   * When the owner authorized the app, taken before the OAuth code
   * exchange: a shop webhook Shopify triggered after it is about this
   * install, one triggered at or before it about an earlier one.
   */
  authorizedAt: Date;
  /** The callback request's client IP and user agent, for the audit event. */
  requestMeta?: { ipAddress: string | null; userAgent: string | null };
}

export interface RemoveShopifyConnectionInput {
  workspaceId: string;
  /** Only while the workspace holds this shop; omitted: whichever it holds. */
  shop?: string;
  /** The removed shop is added to `diff`. */
  audit: DisconnectAudit;
}

/** A shop-level webhook that disconnects the shop's owner. */
export interface DisconnectShopifyShopInput {
  shop: string;
  /** `app/uninstalled` or `shop/redact`. */
  topic: string;
  /** `X-Shopify-Triggered-At`; null when missing or unreadable. */
  triggeredAt: Date | null;
}

/**
 * What a shop-level webhook did to the shop's owner. `kept`: the webhook is
 * about an earlier install, so the owner keeps the shop, and what it stored
 * since `authorizedAt` belongs to its current install.
 */
export type ShopifyShopDisconnect =
  | { status: "disconnected"; workspaceId: string }
  | { status: "kept"; workspaceId: string; authorizedAt: Date }
  | { status: "not_connected" };

/** The shop's owner, as a `shop/redact` found it before taking the lock. */
interface ShopifyOwnerProbe {
  workspaceId: string;
  authorizedAt: Date;
  /** Whether the app still answers for the owner's token. */
  isInstalled: boolean;
}

export interface DisconnectShopifyWorkspaceInput {
  workspaceId: string;
  /** Who disconnected it; `isRevoked` is added to the audit event. */
  audit: Omit<DisconnectAudit, "diff">;
}

/**
 * Stores the workspace's Shopify connection. The newest authorization takes
 * over: every other workspace holding the shop is disconnected. A workspace
 * that connects another shop gives up its previous one. A shop that already
 * redeemed a trial ends this workspace's running trial (#686). Returns how
 * many workspaces were disconnected.
 */
export async function connectShopifyShop(
  input: ConnectShopifyShopInput,
): Promise<{ disconnected: number }> {
  return db.transaction(async (tx) => {
    await lockShopifyShop(tx, input.shop, "exclusive");
    const holders = await tx
      .select({ workspaceId: shopifyConnection.workspaceId })
      .from(shopifyConnection)
      .where(
        and(
          eq(shopifyConnection.shop, input.shop),
          ne(shopifyConnection.workspaceId, input.workspaceId),
        ),
      );
    // The connection rows of every workspace this connect writes to,
    // locked up front in one order: two workspaces taking over each
    // other's shops at once would otherwise each delete the other's row,
    // then wait on each other (#686).
    const workspaceIds = [
      ...new Set([input.workspaceId, ...holders.map((h) => h.workspaceId)]),
    ].sort();
    for (const workspaceId of workspaceIds) {
      await tx
        .select({ id: shopifyConnection.id })
        .from(shopifyConnection)
        .where(eq(shopifyConnection.workspaceId, workspaceId))
        .for("update");
    }
    const disconnected: string[] = [];
    for (const holder of holders) {
      const removed = await deleteShopifyConnection(
        tx,
        holder.workspaceId,
        input.shop,
      );
      if (removed !== null) disconnected.push(holder.workspaceId);
    }

    await tx
      .insert(shopifyConnection)
      .values({
        workspaceId: input.workspaceId,
        shop: input.shop,
        authorizedAt: input.authorizedAt,
      })
      .onConflictDoUpdate({
        target: shopifyConnection.workspaceId,
        set: {
          shop: input.shop,
          authorizedAt: input.authorizedAt,
          updatedAt: new Date(),
        },
      });
    await upsertSecret(tx, {
      workspaceId: input.workspaceId,
      name: SHOPIFY_ACCESS_TOKEN_SECRET,
      value: input.accessToken,
      userId: input.userId,
    });
    await upsertSecret(tx, {
      workspaceId: input.workspaceId,
      name: SHOPIFY_SHOP_DOMAIN_SECRET,
      value: input.shop,
      userId: input.userId,
    });
    // The audit chains in one order: another takeover (Salla, Zid, Meta)
    // may audit the same workspaces the other way round (#692). Before the
    // trial claim, which takes this workspace's chain, then its row (#736).
    await acquireWorkspaceAuditLocks(tx, workspaceIds);
    // The OAuth callback proved the shop: one trial per shop (#686).
    const trialEnded = await claimTrialIdentity(tx, input.workspaceId, {
      kind: "shopify",
      id: input.shop,
    });
    for (const workspaceId of disconnected) {
      // No actor or request details: they belong to another workspace.
      await recordDisconnected(tx, workspaceId, input.shop, {
        actorType: "system",
        diff: { reason: "connected_elsewhere" },
      });
    }
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.userId,
        action: "integration.shopify_connected",
        resourceType: "integration",
        resourceId: input.shop,
        ...input.requestMeta,
        diff: { shop: input.shop, ...(trialEnded ? { trialEnded } : {}) },
      },
      tx,
    );
    return { disconnected: disconnected.length };
  });
}

/**
 * Disconnects the workspace in the caller's transaction: its owner row and
 * every `integration:shopify:*` vault row are deleted, and
 * `integration.shopify_disconnected` is recorded in that workspace. Waits
 * for order events in flight. Returns the shop removed; null, with no audit
 * event, when it holds no shop, or not `input.shop` (moved to another shop
 * meanwhile). Without `input.shop`, vault rows are deleted even when it
 * holds no shop.
 */
export async function removeShopifyConnection(
  tx: AuditTx,
  input: RemoveShopifyConnectionInput,
): Promise<string | null> {
  const shop = await deleteShopifyConnection(tx, input.workspaceId, input.shop);
  if (shop !== null) {
    await recordDisconnected(tx, input.workspaceId, shop, input.audit);
  }
  return shop;
}

/**
 * The owner's disconnect from the dashboard, in one transaction under the
 * shop's lock: removes the workspace's connection, then revokes its token
 * (which uninstalls the app from the shop) and records whether that worked.
 * Only a connection it removed is revoked: when another workspace took the
 * shop over first, the app stays installed for it. Null when the workspace
 * holds no shop; any `integration:shopify:*` rows it still has (left by a
 * connect from before the owner rows) are cleared, and nothing is revoked:
 * the shop may be another workspace's now.
 */
export async function disconnectShopifyWorkspace(
  input: DisconnectShopifyWorkspaceInput,
  deps: ShopifyHttpDeps = {},
): Promise<{ shop: string; isRevoked: boolean } | null> {
  return db.transaction(async (tx) => {
    const [held] = await tx
      .select({ shop: shopifyConnection.shop })
      .from(shopifyConnection)
      .where(eq(shopifyConnection.workspaceId, input.workspaceId));
    if (!held) {
      const shop = await removeShopifyConnection(tx, {
        workspaceId: input.workspaceId,
        audit: { ...input.audit, diff: { isRevoked: false } },
      });
      // A connect that landed meanwhile is disconnected, not revoked.
      return shop === null ? null : { shop, isRevoked: false };
    }

    await lockShopifyShop(tx, held.shop, "exclusive");
    const accessToken = await readAccessToken(tx, input.workspaceId);
    const shop = await deleteShopifyConnection(
      tx,
      input.workspaceId,
      held.shop,
    );
    if (shop === null) return null;
    // Best effort: the connection is removed even if Shopify is down; the
    // owner can still uninstall the app from the Shopify admin.
    const isRevoked =
      accessToken !== null &&
      (await revokeShopifyAccess({ shop, accessToken }, deps).catch(
        () => false,
      ));
    await recordDisconnected(tx, input.workspaceId, shop, {
      ...input.audit,
      diff: { isRevoked },
    });
    return { shop, isRevoked };
  });
}

/**
 * Disconnects whichever workspace holds the shop, for a shop-level webhook
 * (an uninstall or a shop redact), unless the webhook is not about the
 * owner's install (`kept`):
 * - triggered at or before the owner's authorization: a late delivery for
 *   an earlier install (e.g. the uninstall a disconnect queued, arriving
 *   after a reconnect, by this workspace or another);
 * - `shop/redact` (sent 48 hours after an uninstall) unless Shopify says
 *   the app is gone for the owner's token (401/404): the shop installed it
 *   again meanwhile.
 * `not_connected` when no workspace holds the shop, so retries are no-ops.
 * Throws `shopifyRetryLater` (503) while the shop's lock is taken, or when
 * Shopify cannot say whether the app is installed.
 */
export async function disconnectShopifyShopOwner(
  input: DisconnectShopifyShopInput,
  deps: ShopifyHttpDeps = {},
): Promise<ShopifyShopDisconnect> {
  // Before any lock or transaction: the call to Shopify can take seconds.
  const probe =
    input.topic === "shop/redact"
      ? await probeShopifyOwner(input.shop, deps)
      : null;
  return db.transaction(async (tx) => {
    await tryLockShopifyShop(tx, input.shop, "exclusive");
    const [owner] = await tx
      .select({
        workspaceId: shopifyConnection.workspaceId,
        authorizedAt: shopifyConnection.authorizedAt,
      })
      .from(shopifyConnection)
      .where(eq(shopifyConnection.shop, input.shop))
      .for("update");
    if (!owner) return { status: "not_connected" };
    const isEarlierInstall =
      (input.triggeredAt !== null &&
        input.triggeredAt.getTime() <= owner.authorizedAt.getTime()) ||
      (input.topic === "shop/redact" && !isProbedGone(probe, owner));
    if (isEarlierInstall) {
      return {
        status: "kept",
        workspaceId: owner.workspaceId,
        authorizedAt: owner.authorizedAt,
      };
    }
    await removeShopifyConnection(tx, {
      workspaceId: owner.workspaceId,
      shop: input.shop,
      audit: { actorType: "system", diff: { topic: input.topic } },
    });
    return { status: "disconnected", workspaceId: owner.workspaceId };
  });
}

/**
 * Runs `deliver` for the workspace connected to the shop, in one transaction
 * that holds its owner row (FOR SHARE) until `deliver`'s writes commit.
 * Returns that workspace; null, with nothing run, when none holds the shop.
 * Throws `shopifyRetryLater` (503) while a connect or a disconnect of the
 * shop holds its lock: Shopify's retry then reads the new owner.
 */
export async function withShopifyShopOwner(
  shop: string,
  deliver: (tx: AuditTx, workspaceId: string) => Promise<unknown>,
): Promise<string | null> {
  return db.transaction(async (tx) => {
    await tryLockShopifyShop(tx, shop, "shared");
    const [owner] = await tx
      .select({ workspaceId: shopifyConnection.workspaceId })
      .from(shopifyConnection)
      .where(eq(shopifyConnection.shop, shop))
      .for("share");
    if (!owner) return null;
    await deliver(tx, owner.workspaceId);
    return owner.workspaceId;
  });
}

/**
 * The shop's transaction lock, waited for: exclusive for a connect or a
 * dashboard disconnect, so those of one shop run one at a time. Webhooks
 * use `tryLockShopifyShop`.
 */
async function lockShopifyShop(
  tx: AuditTx,
  shop: string,
  mode: "exclusive" | "shared",
): Promise<void> {
  const key = `shopify-shop:${shop}`;
  await tx.execute(
    mode === "exclusive"
      ? sql`select pg_advisory_xact_lock(hashtext(${key}))`
      : sql`select pg_advisory_xact_lock_shared(hashtext(${key}))`,
  );
}

/**
 * The shop's transaction lock for a webhook: exclusive for an uninstall or a
 * shop redact, shared for an order event (events do not block each other).
 * Taken only if it is free now; else throws `shopifyRetryLater` (503), so
 * the webhook holds no connection while a connect or a dashboard
 * disconnect (which calls Shopify under the lock) runs.
 */
async function tryLockShopifyShop(
  tx: AuditTx,
  shop: string,
  mode: "exclusive" | "shared",
): Promise<void> {
  const key = `shopify-shop:${shop}`;
  const [row] = await tx.execute<{ locked: boolean }>(
    mode === "exclusive"
      ? sql`select pg_try_advisory_xact_lock(hashtext(${key})) as locked`
      : sql`select pg_try_advisory_xact_lock_shared(hashtext(${key})) as locked`,
  );
  if (!row?.locked) {
    throw shopifyRetryLater(
      "The Shopify shop is being connected or disconnected",
    );
  }
}

/**
 * Deletes the workspace's owner row (only while it holds `shop`, when
 * given), then its vault rows. Returns the shop removed. Without `shop`, the
 * vault rows go even when there is no owner row: a connect from before the
 * owner rows existed (a rolling deploy) left only those.
 */
async function deleteShopifyConnection(
  tx: AuditTx,
  workspaceId: string,
  shop?: string,
): Promise<string | null> {
  const [removed] = await tx
    .delete(shopifyConnection)
    .where(
      and(
        eq(shopifyConnection.workspaceId, workspaceId),
        shop === undefined ? undefined : eq(shopifyConnection.shop, shop),
      ),
    )
    .returning({ shop: shopifyConnection.shop });
  if (!removed && shop !== undefined) return null;
  await tx
    .delete(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        like(workspaceSecret.name, SHOPIFY_SECRET_PATTERN),
      ),
    );
  return removed?.shop ?? null;
}

async function recordDisconnected(
  tx: AuditTx,
  workspaceId: string,
  shop: string,
  audit: DisconnectAudit,
): Promise<void> {
  await recordAuditEvent(
    {
      workspaceId,
      action: "integration.shopify_disconnected",
      resourceType: "integration",
      resourceId: shop,
      ...audit,
      diff: { shop, ...audit.diff },
    },
    tx,
  );
}

/**
 * The shop's owner and whether the app still answers for its token. Null
 * when no workspace holds the shop. A token that is missing or cannot be
 * decrypted counts as uninstalled, so the redact goes ahead. Throws
 * `shopifyRetryLater` (503) when Shopify does not tell.
 */
async function probeShopifyOwner(
  shop: string,
  deps: ShopifyHttpDeps,
): Promise<ShopifyOwnerProbe | null> {
  const [owner] = await db
    .select({
      workspaceId: shopifyConnection.workspaceId,
      authorizedAt: shopifyConnection.authorizedAt,
    })
    .from(shopifyConnection)
    .where(eq(shopifyConnection.shop, shop));
  if (!owner) return null;
  const accessToken = await readAccessToken(db, owner.workspaceId);
  const isInstalled =
    accessToken !== null &&
    (await isShopifyAppInstalled({ shop, accessToken }, deps));
  return { ...owner, isInstalled };
}

/**
 * Whether the probe saw this very install gone: the same owner and
 * authorization, and Shopify no longer answering for its token. An owner
 * that connected or reconnected since is a newer install.
 */
function isProbedGone(
  probe: ShopifyOwnerProbe | null,
  owner: { workspaceId: string; authorizedAt: Date },
): boolean {
  return (
    probe !== null &&
    !probe.isInstalled &&
    probe.workspaceId === owner.workspaceId &&
    probe.authorizedAt.getTime() === owner.authorizedAt.getTime()
  );
}

/**
 * The workspace's Shopify token; null when it has none, or it cannot be
 * decrypted (then there is nothing to revoke or ask Shopify with, and a
 * disconnect or a redact still completes).
 */
async function readAccessToken(
  reader: Pick<typeof db, "select">,
  workspaceId: string,
): Promise<string | null> {
  const [row] = await reader
    .select({ encryptedValue: workspaceSecret.encryptedValue })
    .from(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        eq(workspaceSecret.name, SHOPIFY_ACCESS_TOKEN_SECRET),
      ),
    );
  if (!row) return null;
  try {
    return decryptWorkspaceSecret(
      workspaceId,
      SHOPIFY_ACCESS_TOKEN_SECRET,
      row.encryptedValue,
    );
  } catch {
    return null;
  }
}

async function upsertSecret(
  tx: AuditTx,
  input: { workspaceId: string; name: string; value: string; userId: string },
): Promise<void> {
  const encryptedValue = encryptWorkspaceSecret(
    input.workspaceId,
    input.name,
    input.value,
  );
  await tx
    .insert(workspaceSecret)
    .values({
      workspaceId: input.workspaceId,
      name: input.name,
      encryptedValue,
      keyVersion: 1,
      createdBy: input.userId,
    })
    .onConflictDoUpdate({
      target: [workspaceSecret.workspaceId, workspaceSecret.name],
      set: {
        encryptedValue,
        keyVersion: sql`${workspaceSecret.keyVersion} + 1`,
      },
    });
}
