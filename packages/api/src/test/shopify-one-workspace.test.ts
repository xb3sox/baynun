/**
 * Issue #577: a Shopify shop is connected to at most one workspace. The
 * newest authorization takes over: connecting a shop disconnects every other
 * workspace holding it (with a `connected_elsewhere` audit event in that
 * workspace), a unique index keeps it that way, and order events go to the
 * one owner in a transaction that holds its connection row, so an event that
 * arrives during a disconnect stores nothing.
 */
import { Hono } from "hono";
import { createHmac } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";

import { and, eq, inArray, like, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  channelConnection,
  organization,
  shopifyConnection,
  user,
  whatsappEventSend,
  whatsappEventTemplate,
  whatsappTemplate,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import {
  connectShopifyShop,
  disconnectShopifyWorkspace,
  removeShopifyConnection,
} from "../modules/integrations/shopify/connection";
import ordersCreate from "../modules/integrations/shopify/fixtures/orders-create.json";
import {
  SHOPIFY_ACCESS_TOKEN_SECRET,
  SHOPIFY_API_VERSION,
  SHOPIFY_SHOP_DOMAIN_SECRET,
} from "../modules/integrations/shopify/service";
import {
  createDbShopifyCredentialStore,
  createShopifyWebhookRouter,
  dbShopifyCredentialStore,
} from "../modules/integrations/shopify/webhooks";
import { encryptWorkspaceSecret } from "../modules/tools/secrets-vault";
import { onError } from "../utils/on-error";

import type {
  SafeHttpDeps,
  SafeHttpRequestDispatchInput,
} from "../modules/core/safe-http";
import type { ShopifyCredentialStore } from "../modules/integrations/shopify/webhooks";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const APP_SECRET = `i577-shopify-secret-${RUN_ID}`;
const OWNER_SECRET = "MY_API_KEY";
const orgIds: string[] = [];
const userIds: string[] = [];

function webhookAppWith(store: ShopifyCredentialStore) {
  return new Hono<{ Variables: { locale: string } }>()
    .route(
      "/webhooks",
      createShopifyWebhookRouter({ getClientSecret: () => APP_SECRET, store }),
    )
    .onError(onError);
}

const webhookApp = webhookAppWith(dbShopifyCredentialStore);

interface Workspace {
  id: string;
  userId: string;
}

let seq = 0;
const nextSeq = () => (seq += 1);
const shopOf = (label: string) => `i577-${label}-${RUN_ID}.myshopify.com`;

/**
 * A workspace whose owner mapped new orders to an approved template, so an
 * order event leaves a send-log row there, plus an owner secret of its own.
 */
async function workspace(label: string): Promise<Workspace> {
  const id = generateId();
  const userId = generateId();
  await db.insert(user).values({
    id: userId,
    name: label,
    email: `i577-${label}-${RUN_ID}@example.com`,
    emailVerified: true,
  });
  userIds.push(userId);
  await db.insert(organization).values({
    id,
    name: `I577 ${label}`,
    slug: `i577-${label}-${RUN_ID}`,
    createdAt: new Date(),
  });
  orgIds.push(id);
  const [created] = await db
    .insert(agent)
    .values({ workspaceId: id, name: label, slug: "i577", status: "active" })
    .returning({ id: agent.id });
  const [connection] = await db
    .insert(channelConnection)
    .values({
      workspaceId: id,
      agentId: created!.id,
      phoneNumberId: `i577-${label}-${RUN_ID}`,
      status: "connected",
      sandbox: true,
    })
    .returning({ id: channelConnection.id });
  const [template] = await db
    .insert(whatsappTemplate)
    .values({
      workspaceId: id,
      connectionId: connection!.id,
      name: "order_notice",
      languageCode: "en",
      category: "utility",
      status: "approved",
      bodyText: "Order {{1}}",
      variableCount: 1,
    })
    .returning({ id: whatsappTemplate.id });
  await db.insert(whatsappEventTemplate).values({
    workspaceId: id,
    connectionId: connection!.id,
    event: "order_created",
    templateId: template!.id,
    variables: ["order_number"],
  });
  await db.insert(workspaceSecret).values({
    workspaceId: id,
    name: OWNER_SECRET,
    encryptedValue: encryptWorkspaceSecret(id, OWNER_SECRET, "owner-value"),
  });
  return { id, userId };
}

function connect(ws: Workspace, shop: string, authorizedAt = new Date()) {
  return connectShopifyShop({
    workspaceId: ws.id,
    userId: ws.userId,
    shop,
    accessToken: `shpat_${ws.id}`,
    authorizedAt,
  });
}

interface WebhookOptions {
  /** `X-Shopify-Triggered-At`: when Shopify says the event happened. */
  triggeredAt?: Date;
  /** The store the router uses; the database one by default. */
  store?: ShopifyCredentialStore;
}

function postWebhook(
  topic: string,
  shop: string,
  payload: unknown,
  options: WebhookOptions = {},
) {
  const body = JSON.stringify(payload);
  const app = options.store ? webhookAppWith(options.store) : webhookApp;
  return app.request("/webhooks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-shopify-topic": topic,
      "x-shopify-shop-domain": shop,
      "x-shopify-hmac-sha256": createHmac("sha256", APP_SECRET)
        .update(body, "utf8")
        .digest("base64"),
      ...(options.triggeredAt
        ? { "x-shopify-triggered-at": options.triggeredAt.toISOString() }
        : {}),
    },
    body,
  });
}

const uninstalledPayload = (shop: string) => ({
  id: 1,
  myshopify_domain: shop,
});

/**
 * A fake Shopify Admin API answering every request with `status`, after
 * `onRequest` (if any) has run.
 */
function fakeShopify(
  status: number | Error,
  body: unknown = {},
  onRequest?: () => Promise<void>,
): { safeHttpDeps: SafeHttpDeps; calls: SafeHttpRequestDispatchInput[] } {
  const calls: SafeHttpRequestDispatchInput[] = [];
  return {
    calls,
    safeHttpDeps: {
      resolveDns: async () => [{ address: "23.227.38.65", family: 4 }],
      requestImpl: async (input) => {
        await onRequest?.();
        calls.push(input);
        if (status instanceof Error) throw status;
        return {
          status,
          headers: { "content-type": "application/json" },
          bodyBuffer: Buffer.from(JSON.stringify(body)),
        };
      },
    },
  };
}

/** What each Shopify request was: method, URL and the token it carried. */
const requestsOf = (calls: SafeHttpRequestDispatchInput[]) =>
  calls.map((call) => [
    call.method,
    call.url.toString(),
    call.headers["x-shopify-access-token"],
  ]);

/** The owner's disconnect from the dashboard (DELETE). */
function disconnectFromDashboard(ws: Workspace, shopify = fakeShopify(200)) {
  return disconnectShopifyWorkspace(
    {
      workspaceId: ws.id,
      audit: { actorType: "user", actorId: ws.userId },
    },
    { safeHttpDeps: shopify.safeHttpDeps },
  );
}

/**
 * A transaction holding the shop's lock, as a connect or a dashboard
 * disconnect of it does. `held` gets its backend pid.
 */
function holdShopLock(
  shop: string,
  release: Promise<void>,
  held: (pid: number) => void,
) {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`shopify-shop:${shop}`}))`,
    );
    const [row] = await tx.execute<{ pid: number }>(
      sql`select pg_backend_pid() as pid`,
    );
    held(row?.pid ?? 0);
    await release;
  });
}

/** Whether nobody holds the shop's lock right now. */
function isShopLockFree(shop: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtext(${`shopify-shop:${shop}`})) as locked`,
    );
    return row?.locked ?? false;
  });
}

/** How many sessions wait on a lock that `pid` holds. */
async function blockedBy(pid: number): Promise<number> {
  const [row] = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity
        where ${pid}::int = any(pg_blocking_pids(pid))`,
  );
  return row?.n ?? 0;
}

/** The database clock, to the millisecond. */
async function databaseNow(): Promise<Date> {
  const [row] = await db.execute<{ ms: string }>(
    sql`select floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text as ms`,
  );
  return new Date(Number(row?.ms));
}

/** The shop's send-log keys, per workspace. */
async function shopSends(shop: string, workspaceIds: string[]) {
  return Promise.all(workspaceIds.map((id) => sendsOf(id, shop)));
}

/** A transaction holding the workspace's connection row. */
function holdConnectionRow(
  workspaceId: string,
  release: Promise<void>,
  held: () => void,
) {
  return db.transaction(async (tx) => {
    await tx
      .select()
      .from(shopifyConnection)
      .where(eq(shopifyConnection.workspaceId, workspaceId))
      .for("update");
    held();
    await release;
  });
}

/** A distinct new order of the fixture's buyer (no thread: `no_opt_in`). */
function newOrder() {
  const id = 5_770_000_000_000 + nextSeq();
  return { ...ordersCreate, id, name: `#${id}` };
}

const orderKey = (shop: string, id: number) =>
  `shopify:${shop}:orders/create:${id}`;

/** The send-log keys a workspace holds for the shop's orders. */
async function sendsOf(workspaceId: string, shop: string): Promise<string[]> {
  const rows = await db
    .select({ eventKey: whatsappEventSend.eventKey })
    .from(whatsappEventSend)
    .where(
      and(
        eq(whatsappEventSend.workspaceId, workspaceId),
        like(whatsappEventSend.eventKey, `shopify:${shop}:%`),
      ),
    )
    .orderBy(whatsappEventSend.createdAt);
  return rows.map((row) => row.eventKey);
}

async function secretNames(workspaceId: string): Promise<string[]> {
  const rows = await db
    .select({ name: workspaceSecret.name })
    .from(workspaceSecret)
    .where(eq(workspaceSecret.workspaceId, workspaceId));
  return rows.map((row) => row.name).sort();
}

async function ownersOf(shop: string): Promise<string[]> {
  const rows = await db
    .select({ workspaceId: shopifyConnection.workspaceId })
    .from(shopifyConnection)
    .where(eq(shopifyConnection.shop, shop));
  return rows.map((row) => row.workspaceId);
}

async function auditOf(workspaceId: string, action: string) {
  return db
    .select({
      actorType: auditEvent.actorType,
      actorId: auditEvent.actorId,
      resourceId: auditEvent.resourceId,
      ipAddress: auditEvent.ipAddress,
      userAgent: auditEvent.userAgent,
      diff: auditEvent.diff,
    })
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, workspaceId),
        eq(auditEvent.action, action),
      ),
    )
    .orderBy(auditEvent.sequenceNumber);
}

const CONNECTED_SECRETS = [
  "integration:shopify:access_token",
  "integration:shopify:shop_domain",
  OWNER_SECRET,
].sort();

/** A promise and the function that settles it. */
function gate(): { open: () => void; opened: Promise<void> } {
  const settlers: (() => void)[] = [];
  const opened = new Promise<void>((resolve) => {
    settlers.push(resolve);
  });
  return { open: () => settlers.forEach((settle) => settle()), opened };
}

/** Whether `promise` is still pending after `ms`. */
async function isPending(promise: Promise<unknown>, ms = 300) {
  const pending = Symbol("pending");
  const winner = await Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(pending), ms)),
  ]);
  return winner === pending;
}

afterAll(async () => {
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("Issue #577: one workspace per Shopify shop", () => {
  it("the newest authorization takes over: B connecting A's shop disconnects A, with an audit event in A", async () => {
    const a = await workspace("take-a");
    const b = await workspace("take-b");
    const shop = shopOf("take");

    await expect(connect(a, shop)).resolves.toEqual({ disconnected: 0 });
    const first = newOrder();
    expect((await postWebhook("orders/create", shop, first)).status).toBe(200);
    expect(await sendsOf(a.id, shop)).toEqual([orderKey(shop, first.id)]);

    await expect(connect(b, shop)).resolves.toEqual({ disconnected: 1 });

    // A lost the connection; its own secret is untouched.
    expect(await secretNames(a.id)).toEqual([OWNER_SECRET]);
    expect(await secretNames(b.id)).toEqual(CONNECTED_SECRETS);
    expect(await ownersOf(shop)).toEqual([b.id]);
    expect(await auditOf(a.id, "integration.shopify_disconnected")).toEqual([
      {
        actorType: "system",
        actorId: null,
        resourceId: shop,
        ipAddress: null,
        userAgent: null,
        diff: { shop, reason: "connected_elsewhere" },
      },
    ]);
    expect(await auditOf(b.id, "integration.shopify_connected")).toHaveLength(
      1,
    );

    // The next order goes to B only.
    const next = newOrder();
    expect((await postWebhook("orders/create", shop, next)).status).toBe(200);
    expect(await sendsOf(a.id, shop)).toEqual([orderKey(shop, first.id)]);
    expect(await sendsOf(b.id, shop)).toEqual([orderKey(shop, next.id)]);

    // B authorizing again disconnects nobody.
    await expect(connect(b, shop)).resolves.toEqual({ disconnected: 0 });
    expect(
      await auditOf(a.id, "integration.shopify_disconnected"),
    ).toHaveLength(1);
  });

  it("tenancy: a takeover touches only the workspace that held the shop, and tells it nothing about the new one", async () => {
    const a = await workspace("ten-a");
    const b = await workspace("ten-b");
    const c = await workspace("ten-c");
    const shop = shopOf("ten");
    const shopC = shopOf("ten-c");
    await connect(a, shop);
    await connect(c, shopC);

    await connect(b, shop);

    // C, on another shop, keeps its connection and its orders.
    expect(await secretNames(c.id)).toEqual(CONNECTED_SECRETS);
    expect(await ownersOf(shopC)).toEqual([c.id]);
    expect(await auditOf(c.id, "integration.shopify_disconnected")).toEqual([]);
    const order = newOrder();
    expect((await postWebhook("orders/create", shopC, order)).status).toBe(200);
    expect(await sendsOf(c.id, shopC)).toEqual([orderKey(shopC, order.id)]);
    expect(await sendsOf(a.id, shopC)).toEqual([]);
    expect(await sendsOf(b.id, shopC)).toEqual([]);

    // A's audit trail names neither B nor B's user.
    const trailA = await db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.workspaceId, a.id));
    expect(trailA.length).toBeGreaterThan(0);
    expect(JSON.stringify(trailA)).not.toContain(b.id);
    expect(JSON.stringify(trailA)).not.toContain(b.userId);
  });

  it("a unique index allows one workspace per shop and one shop per workspace", async () => {
    const a = await workspace("idx-a");
    const b = await workspace("idx-b");
    const shop = shopOf("idx");
    await connect(a, shop);

    await expect(
      db.insert(shopifyConnection).values({ workspaceId: b.id, shop }),
    ).rejects.toMatchObject({
      cause: { code: "23505", constraint_name: "shopify_connection_shop_idx" },
    });
    await expect(
      db
        .insert(shopifyConnection)
        .values({ workspaceId: a.id, shop: shopOf("idx-2") }),
    ).rejects.toMatchObject({
      cause: {
        code: "23505",
        constraint_name: "shopify_connection_workspace_idx",
      },
    });
  });

  it("a workspace that connects another shop stops getting the first shop's orders", async () => {
    const a = await workspace("move-a");
    const before = shopOf("move-1");
    const after = shopOf("move-2");
    await connect(a, before);
    await connect(a, after);

    expect(await ownersOf(before)).toEqual([]);
    expect(await ownersOf(after)).toEqual([a.id]);
    await postWebhook("orders/create", before, newOrder());
    expect(await sendsOf(a.id, before)).toEqual([]);

    // The owner's disconnect removes whichever shop the workspace holds.
    await expect(
      db.transaction((tx) =>
        removeShopifyConnection(tx, {
          workspaceId: a.id,
          audit: { actorType: "user", actorId: a.userId, diff: {} },
        }),
      ),
    ).resolves.toBe(after);
    expect(await ownersOf(after)).toEqual([]);
    expect(await secretNames(a.id)).toEqual([OWNER_SECRET]);
    expect(
      (await auditOf(a.id, "integration.shopify_disconnected")).map((row) => [
        row.resourceId,
        row.diff,
      ]),
    ).toEqual([[after, { shop: after }]]);
  });

  it("an order event that arrives during a disconnect waits for it and stores nothing", async () => {
    const a = await workspace("race-a");
    const shop = shopOf("race");
    await connect(a, shop);

    const removed = gate();
    const release = gate();
    const disconnect = db.transaction(async (tx) => {
      await removeShopifyConnection(tx, {
        workspaceId: a.id,
        shop,
        audit: { actorType: "system", diff: { shop, topic: "test" } },
      });
      removed.open();
      await release.opened;
    });
    await removed.opened;

    const order = newOrder();
    const delivery = Promise.resolve(postWebhook("orders/create", shop, order));
    // It waits on A's connection row instead of reading the old owner.
    expect(await isPending(delivery)).toBe(true);
    release.open();
    await disconnect;

    expect((await delivery).status).toBe(200);
    expect(await sendsOf(a.id, shop)).toEqual([]);
    // After the disconnect, still nothing.
    await postWebhook("orders/create", shop, newOrder());
    expect(await sendsOf(a.id, shop)).toEqual([]);
  });

  it("an order event during a takeover gets 503; Shopify's retry goes to the new owner", async () => {
    const a = await workspace("swap-a");
    const b = await workspace("swap-b");
    const shop = shopOf("swap");
    await connect(a, shop);

    // B's connect is held up while it removes A: a test transaction holds
    // A's owner row, so the connect stops there, inside its transaction.
    const held = gate();
    const release = gate();
    const holder = db.transaction(async (tx) => {
      await tx
        .select()
        .from(shopifyConnection)
        .where(eq(shopifyConnection.workspaceId, a.id))
        .for("update");
      held.open();
      await release.opened;
    });
    await held.opened;
    const takeover = connect(b, shop);
    expect(await isPending(takeover)).toBe(true);

    // An order event now finds the shop's lock taken: 503 at once, so
    // Shopify retries it, and it reads no owner meanwhile.
    const order = newOrder();
    expect((await postWebhook("orders/create", shop, order)).status).toBe(503);
    release.open();
    await holder;
    await expect(takeover).resolves.toEqual({ disconnected: 1 });
    expect(await sendsOf(a.id, shop)).toEqual([]);
    expect(await sendsOf(b.id, shop)).toEqual([]);

    // The retry, after the takeover, goes to the new owner.
    expect((await postWebhook("orders/create", shop, order)).status).toBe(200);
    expect(await sendsOf(a.id, shop)).toEqual([]);
    expect(await sendsOf(b.id, shop)).toEqual([orderKey(shop, order.id)]);
  });

  it("app/uninstalled disconnects the shop's one owner; a customer redact still erases what a former owner holds", async () => {
    const a = await workspace("gdpr-a");
    const b = await workspace("gdpr-b");
    const shop = shopOf("gdpr");
    await connect(a, shop);
    const first = newOrder();
    await postWebhook("orders/create", shop, first);
    await connect(b, shop);
    const second = newOrder();
    await postWebhook("orders/create", shop, second);

    const uninstall = await postWebhook("app/uninstalled", shop, {
      id: 1,
      myshopify_domain: shop,
    });
    expect(uninstall.status).toBe(200);
    expect(await ownersOf(shop)).toEqual([]);
    expect(await secretNames(b.id)).toEqual([OWNER_SECRET]);
    expect(
      (await auditOf(b.id, "integration.shopify_disconnected")).map(
        (row) => row.diff,
      ),
    ).toEqual([{ shop, topic: "app/uninstalled" }]);
    // A was already disconnected by the takeover: nothing more there.
    expect(
      (await auditOf(a.id, "integration.shopify_disconnected")).map(
        (row) => row.diff,
      ),
    ).toEqual([{ shop, reason: "connected_elsewhere" }]);

    const redact = await postWebhook("customers/redact", shop, {
      shop_domain: shop,
      customer: { id: 1 },
      orders_to_redact: [first.id, second.id],
    });
    expect(redact.status).toBe(200);
    expect(await sendsOf(a.id, shop)).toEqual([]);
    expect(await sendsOf(b.id, shop)).toEqual([]);
  });

  it("a late app/uninstalled, triggered at or before the owner's authorization, leaves the owner connected", async () => {
    const a = await workspace("late-a");
    const b = await workspace("late-b");
    const shop = shopOf("late");
    await connect(a, shop);

    // A disconnects: the revoke makes Shopify queue app/uninstalled. B
    // authorizes the shop before it arrives, then disconnects and quickly
    // reconnects, which queues another one.
    const start = Date.now();
    const at = (seconds: number) => new Date(start + seconds * 1000);
    await expect(disconnectFromDashboard(a)).resolves.toEqual({
      shop,
      isRevoked: true,
    });
    await connect(b, shop, at(1));
    await disconnectFromDashboard(b);
    await connect(b, shop, at(3));

    for (const triggeredAt of [at(0), at(2), at(3)]) {
      const late = await postWebhook(
        "app/uninstalled",
        shop,
        uninstalledPayload(shop),
        { triggeredAt },
      );
      expect(late.status).toBe(200);
    }
    expect(await ownersOf(shop)).toEqual([b.id]);
    expect(await secretNames(b.id)).toEqual(CONNECTED_SECRETS);

    // An uninstall after the authorization disconnects B.
    await postWebhook("app/uninstalled", shop, uninstalledPayload(shop), {
      triggeredAt: at(4),
    });
    expect(await ownersOf(shop)).toEqual([]);
    expect(await secretNames(b.id)).toEqual([OWNER_SECRET]);
    expect(
      (await auditOf(b.id, "integration.shopify_disconnected")).map(
        (row) => row.diff,
      ),
    ).toEqual([
      { shop, isRevoked: true },
      { shop, topic: "app/uninstalled" },
    ]);
  });

  it("shop/redact leaves the owner connected while its token still answers (reinstalled within the 48 hours)", async () => {
    const b = await workspace("redact-b");
    const shop = shopOf("redact");
    await connect(b, shop);
    const redact = { shop_id: 1, shop_domain: shop };

    const lockFree: boolean[] = [];
    const installed = fakeShopify(200, { shop: { id: 1 } }, async () => {
      lockFree.push(await isShopLockFree(shop));
    });
    const kept = await postWebhook("shop/redact", shop, redact, {
      store: createDbShopifyCredentialStore({
        safeHttpDeps: installed.safeHttpDeps,
      }),
    });
    expect(kept.status).toBe(200);
    expect(await ownersOf(shop)).toEqual([b.id]);
    expect(await secretNames(b.id)).toEqual(CONNECTED_SECRETS);
    expect(requestsOf(installed.calls)).toEqual([
      [
        "GET",
        `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/shop.json?fields=id`,
        `shpat_${b.id}`,
      ],
    ]);
    // Asked before the webhook took the shop's lock.
    expect(lockFree).toEqual([true]);

    // Once the token no longer answers, the redact disconnects it.
    const uninstalled = fakeShopify(401);
    await postWebhook("shop/redact", shop, redact, {
      store: createDbShopifyCredentialStore({
        safeHttpDeps: uninstalled.safeHttpDeps,
      }),
    });
    expect(await ownersOf(shop)).toEqual([]);
    expect(await secretNames(b.id)).toEqual([OWNER_SECRET]);
    expect(
      (await auditOf(b.id, "integration.shopify_disconnected")).map(
        (row) => row.diff,
      ),
    ).toEqual([{ shop, topic: "shop/redact" }]);
  });

  it("the dashboard disconnect revokes only a connection it removed: after a takeover it leaves the new owner installed", async () => {
    const a = await workspace("del-a");
    const b = await workspace("del-b");
    const shop = shopOf("del");
    await connect(a, shop);

    // B's connect of the shop is under way when A disconnects: both wait
    // for the shop's lock, B first.
    const held = gate();
    const release = gate();
    const holder = holdShopLock(shop, release.opened, held.open);
    await held.opened;
    const takeover = connect(b, shop);
    expect(await isPending(takeover)).toBe(true);
    const shopifyA = fakeShopify(200);
    const disconnect = disconnectFromDashboard(a, shopifyA);
    expect(await isPending(disconnect)).toBe(true);
    release.open();
    await holder;

    await expect(takeover).resolves.toEqual({ disconnected: 1 });
    await expect(disconnect).resolves.toBeNull();
    expect(shopifyA.calls).toEqual([]);
    expect(await ownersOf(shop)).toEqual([b.id]);
    expect(await secretNames(b.id)).toEqual(CONNECTED_SECRETS);

    // B's own disconnect revokes B's token once its connection is removed.
    const shopifyB = fakeShopify(200);
    await expect(disconnectFromDashboard(b, shopifyB)).resolves.toEqual({
      shop,
      isRevoked: true,
    });
    expect(requestsOf(shopifyB.calls)).toEqual([
      [
        "DELETE",
        `https://${shop}/admin/api_permissions/current.json`,
        `shpat_${b.id}`,
      ],
    ]);
    expect(await ownersOf(shop)).toEqual([]);
    expect(await secretNames(b.id)).toEqual([OWNER_SECRET]);
    expect(await auditOf(b.id, "integration.shopify_disconnected")).toEqual([
      {
        actorType: "user",
        actorId: b.userId,
        resourceId: shop,
        ipAddress: null,
        userAgent: null,
        diff: { shop, isRevoked: true },
      },
    ]);

    // Shopify unreachable: still disconnected here, not revoked.
    await connect(b, shop);
    await expect(
      disconnectFromDashboard(b, fakeShopify(new Error("ECONNRESET"))),
    ).resolves.toEqual({ shop, isRevoked: false });
    expect(await ownersOf(shop)).toEqual([]);
  });

  it("an uninstall during a takeover gets 503; its retry is judged against the new owner", async () => {
    const a = await workspace("wait-a");
    const b = await workspace("wait-b");
    const shop = shopOf("wait");
    await connect(a, shop);

    // B's connect stops while removing A (a test transaction holds A's
    // row), holding the shop's lock.
    const held = gate();
    const release = gate();
    const holder = holdConnectionRow(a.id, release.opened, held.open);
    await held.opened;
    const authorizedAt = new Date();
    const takeover = connect(b, shop, authorizedAt);
    expect(await isPending(takeover)).toBe(true);

    // The merchant uninstalls the app after authorizing B. Sent during the
    // connect, it is refused (503); Shopify retries it after.
    const uninstall = () =>
      postWebhook("app/uninstalled", shop, uninstalledPayload(shop), {
        triggeredAt: new Date(authorizedAt.getTime() + 1000),
      });
    expect((await uninstall()).status).toBe(503);
    release.open();
    await holder;
    await expect(takeover).resolves.toEqual({ disconnected: 1 });
    expect(await ownersOf(shop)).toEqual([b.id]);
    expect((await uninstall()).status).toBe(200);

    expect(await ownersOf(shop)).toEqual([]);
    expect(await secretNames(b.id)).toEqual([OWNER_SECRET]);
    expect(
      (await auditOf(b.id, "integration.shopify_disconnected")).map(
        (row) => row.diff,
      ),
    ).toEqual([{ shop, topic: "app/uninstalled" }]);
  });

  it("an uninstall and the same workspace's connect of another shop do not deadlock", async () => {
    const w = await workspace("lock-w");
    const first = shopOf("lock-1");
    const second = shopOf("lock-2");
    await connect(w, first);

    // Both queue on W's connection row: the uninstall of the first shop,
    // then W's connect of the second.
    const held = gate();
    const release = gate();
    const holder = holdConnectionRow(w.id, release.opened, held.open);
    await held.opened;
    const uninstall = Promise.resolve(
      postWebhook("app/uninstalled", first, uninstalledPayload(first)),
    );
    expect(await isPending(uninstall)).toBe(true);
    const move = connect(w, second);
    expect(await isPending(move)).toBe(true);
    release.open();
    await holder;

    expect((await uninstall).status).toBe(200);
    await expect(move).resolves.toEqual({ disconnected: 0 });
    expect(await ownersOf(first)).toEqual([]);
    expect(await ownersOf(second)).toEqual([w.id]);
    expect(await secretNames(w.id)).toEqual(CONNECTED_SECRETS);
  });

  it("the dashboard disconnect clears Shopify vault rows left without a connection row (a connect by an older deploy)", async () => {
    const w = await workspace("orphan");
    const shop = shopOf("orphan");
    const values: [string, string][] = [
      [SHOPIFY_ACCESS_TOKEN_SECRET, `shpat_${w.id}`],
      [SHOPIFY_SHOP_DOMAIN_SECRET, shop],
    ];
    await db.insert(workspaceSecret).values(
      values.map(([name, value]) => ({
        workspaceId: w.id,
        name,
        encryptedValue: encryptWorkspaceSecret(w.id, name, value),
      })),
    );

    const shopify = fakeShopify(200);
    await expect(disconnectFromDashboard(w, shopify)).resolves.toBeNull();
    // Not revoked: the shop may be another workspace's now.
    expect(shopify.calls).toEqual([]);
    expect(await secretNames(w.id)).toEqual([OWNER_SECRET]);
  });

  it("a Shopify retry of an event the former owner handled is not handled again by the new owner", async () => {
    const a = await workspace("retry-a");
    const b = await workspace("retry-b");
    const shop = shopOf("retry");
    await connect(a, shop);
    const order = newOrder();
    await postWebhook("orders/create", shop, order);
    expect(await sendsOf(a.id, shop)).toEqual([orderKey(shop, order.id)]);

    await connect(b, shop);
    // Shopify did not get A's answer in time and retries the same event.
    expect((await postWebhook("orders/create", shop, order)).status).toBe(200);
    expect(await sendsOf(b.id, shop)).toEqual([]);

    const next = newOrder();
    await postWebhook("orders/create", shop, next);
    expect(await sendsOf(b.id, shop)).toEqual([orderKey(shop, next.id)]);
  });

  it("a webhook that finds the shop's lock taken gets 503 at once and leaves no connection waiting", async () => {
    const a = await workspace("busy-a");
    const shop = shopOf("busy");
    await connect(a, shop);
    const order = newOrder();

    // A dashboard disconnect of the shop is calling Shopify: a test
    // transaction holds the shop's lock meanwhile.
    const held = gate();
    const release = gate();
    let holderPid = 0;
    const holder = holdShopLock(shop, release.opened, (pid) => {
      holderPid = pid;
      held.open();
    });
    await held.opened;
    try {
      for (const [topic, payload] of [
        ["orders/create", order],
        ["app/uninstalled", uninstalledPayload(shop)],
      ] as const) {
        const response = Promise.resolve(postWebhook(topic, shop, payload));
        expect(await isPending(response, 2000)).toBe(false);
        expect((await response).status).toBe(503);
      }
      expect(await blockedBy(holderPid)).toBe(0);
    } finally {
      release.open();
      await holder;
    }

    // Nothing was stored or removed; Shopify's retry is handled.
    expect(await ownersOf(shop)).toEqual([a.id]);
    expect(await sendsOf(a.id, shop)).toEqual([]);
    expect((await postWebhook("orders/create", shop, order)).status).toBe(200);
    expect(await sendsOf(a.id, shop)).toEqual([orderKey(shop, order.id)]);
  });

  it("a shop/redact skipped for a reinstalled owner erases only what is not its current install's", async () => {
    const a = await workspace("scope-a");
    const b = await workspace("scope-b");
    const shop = shopOf("scope");
    await connect(a, shop);
    const first = newOrder();
    await postWebhook("orders/create", shop, first);
    await connect(b, shop);
    const second = newOrder();
    await postWebhook("orders/create", shop, second);
    // B uninstalls the app and installs it again.
    await disconnectFromDashboard(b);
    await connect(b, shop, new Date((await databaseNow()).getTime() + 1));
    const third = newOrder();
    await postWebhook("orders/create", shop, third);
    expect(await shopSends(shop, [a.id, b.id])).toEqual([
      [orderKey(shop, first.id)],
      [orderKey(shop, second.id), orderKey(shop, third.id)],
    ]);

    // The redact of the earlier install arrives; B's token still answers.
    const installed = fakeShopify(200, { shop: { id: 1 } });
    const response = await postWebhook(
      "shop/redact",
      shop,
      { shop_id: 1, shop_domain: shop },
      {
        store: createDbShopifyCredentialStore({
          safeHttpDeps: installed.safeHttpDeps,
        }),
      },
    );
    expect(response.status).toBe(200);
    expect(await ownersOf(shop)).toEqual([b.id]);
    // A's copy and B's earlier install's are erased; B's current one stays.
    expect(await shopSends(shop, [a.id, b.id])).toEqual([
      [],
      [orderKey(shop, third.id)],
    ]);
  });

  it("shop/redact gets 503 when Shopify cannot say whether the app is installed; 404 disconnects", async () => {
    const b = await workspace("probe-b");
    const shop = shopOf("probe");
    await connect(b, shop);
    const order = newOrder();
    await postWebhook("orders/create", shop, order);
    const redact = (answer: number | Error) =>
      postWebhook(
        "shop/redact",
        shop,
        { shop_id: 1, shop_domain: shop },
        {
          store: createDbShopifyCredentialStore({
            safeHttpDeps: fakeShopify(answer).safeHttpDeps,
          }),
        },
      );

    for (const answer of [429, 500, 503, new Error("ETIMEDOUT")]) {
      expect((await redact(answer)).status).toBe(503);
    }
    // Nothing disconnected or erased: Shopify retries the redact.
    expect(await ownersOf(shop)).toEqual([b.id]);
    expect(await secretNames(b.id)).toEqual(CONNECTED_SECRETS);
    expect(await sendsOf(b.id, shop)).toEqual([orderKey(shop, order.id)]);

    expect((await redact(404)).status).toBe(200);
    expect(await ownersOf(shop)).toEqual([]);
    expect(await sendsOf(b.id, shop)).toEqual([]);
  });

  it("an owner token that cannot be decrypted does not block a shop/redact or a dashboard disconnect", async () => {
    const b = await workspace("undecrypt-b");
    const c = await workspace("undecrypt-c");
    const shop = shopOf("undecrypt");
    const shopC = shopOf("undecrypt-c");
    await connect(b, shop);
    await connect(c, shopC);
    const order = newOrder();
    await postWebhook("orders/create", shop, order);
    await db
      .update(workspaceSecret)
      .set({ encryptedValue: "v1:AAAA:AAAA:AAAA" })
      .where(
        and(
          inArray(workspaceSecret.workspaceId, [b.id, c.id]),
          eq(workspaceSecret.name, SHOPIFY_ACCESS_TOKEN_SECRET),
        ),
      );

    // Taken as uninstalled: the redact disconnects and erases.
    const shopify = fakeShopify(200);
    const response = await postWebhook(
      "shop/redact",
      shop,
      { shop_id: 1, shop_domain: shop },
      {
        store: createDbShopifyCredentialStore({
          safeHttpDeps: shopify.safeHttpDeps,
        }),
      },
    );
    expect(response.status).toBe(200);
    expect(shopify.calls).toEqual([]);
    expect(await ownersOf(shop)).toEqual([]);
    expect(await secretNames(b.id)).toEqual([OWNER_SECRET]);
    expect(await sendsOf(b.id, shop)).toEqual([]);

    // The dashboard disconnect removes it, with nothing to revoke.
    const shopifyC = fakeShopify(200);
    await expect(disconnectFromDashboard(c, shopifyC)).resolves.toEqual({
      shop: shopC,
      isRevoked: false,
    });
    expect(shopifyC.calls).toEqual([]);
    expect(await ownersOf(shopC)).toEqual([]);
  });
});
