import { Hono } from "hono";
import * as z from "zod";

import { eq } from "@workspace/db";
import { organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../../env";
import {
  enforceAuth,
  enforceOrganizationPermission,
  validate,
} from "../../../middleware";
import { extractRequestAuditMeta, recordAuditEvent } from "../../audit/service";
import { claimTrialIdentity } from "../../billing/trial-identity";
import { upsertSecret } from "../salla/connection";
import {
  deleteZidSecrets,
  findZidStoreOwners,
  getZidConfig,
  getZidCredentials,
  isConnectedToOtherZidStore,
  isZidConfigured,
  isZidConnected,
  lockZidStore,
  lockZidStoreOwners,
  readZidCredentials,
  removeZidConnection,
  storeZidTokens,
  recordZidStoreTakeovers,
  takeOverZidStore,
  ZID_CALLBACK_PATH,
  ZID_WEBHOOK_PATH,
  zidConnectedAt,
} from "./connection";
import { dispatchZidOrderEvent, parseZidOrderEvent } from "./order-events";
import {
  buildZidInstallUrl,
  createZidState,
  exchangeZidCode,
  fetchZidStoreProfile,
  lookupZidOrder,
  subscribeZidWebhooks,
  verifyZidState,
  verifyZidWebhookAuthorization,
  ZID_ORDER_EVENTS,
  ZID_PRODUCT_EVENTS,
  ZID_STORE_ID_SECRET,
  ZID_UNINSTALL_EVENT,
  zidStoreMarker,
} from "./service";
import {
  canQueueZidProductResync,
  isZidProductEventName,
  listZidSources,
  queueZidCatalogSync,
  requestZidProductResync,
} from "./sync";

import type { StoreEventsStatus } from "@workspace/shared/constants";

const orderLookupSchema = z.object({
  orderNumber: z
    .string()
    .trim()
    .regex(/^#?[0-9]{1,20}$/, "Invalid order number"),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ()-]{9,20}$/, "Invalid phone number"),
});

const callbackQuerySchema = z.object({
  code: z.string().min(1).max(2048),
  state: z.string().min(1).max(2048),
});

/**
 * A Zid delivery: app events (from the Partner Dashboard) name themselves
 * in `event_name`; store events (registered per store) are the resource
 * itself, with the event and the store on the target URL. Both carry
 * `store_id` in the body as well.
 */
const webhookSchema = z
  .object({
    event_name: z.string().optional(),
    store_id: z
      .union([z.number(), z.string().min(1)])
      .transform(String)
      .optional(),
  })
  .loose();

const webhookQuerySchema = z.object({
  event: z.string().max(100).optional(),
  store: z.string().max(64).optional(),
});

/**
 * Public Zid endpoints under /api/integrations/zid:
 * - GET /callback: OAuth redirect (signed-in user who started the install)
 * - POST /webhook: Zid store and app events, verified by Basic auth
 */
export const zidPublicRouter = new Hono()
  .get(
    "/callback",
    enforceAuth,
    (c, next) => {
      const config = getZidConfig();
      const parsed = callbackQuerySchema.safeParse(c.req.query());
      if (!parsed.success) {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "zid.invalid_callback",
          message: "Zid callback is missing code or state",
        });
      }
      const state = verifyZidState(parsed.data.state, config.clientSecret);
      return enforceOrganizationPermission({
        organizationId: state.workspaceId,
        permissions: { agent: ["tools"] },
      })(c, next);
    },
    async (c) => {
      const config = getZidConfig();
      const { code, state: rawState } = callbackQuerySchema.parse(
        c.req.query(),
      );
      const state = verifyZidState(rawState, config.clientSecret);
      const userId = c.var.user.id;
      if (state.userId !== userId) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "zid.invalid_state",
          message: "Zid OAuth was started by a different user",
        });
      }

      const tokens = await exchangeZidCode({
        code,
        redirectUri: `${config.baseUrl}${ZID_CALLBACK_PATH}`,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
      });
      const store = await fetchZidStoreProfile(tokens);
      const storeId = store.id;

      await db.transaction(async (tx) => {
        // One workspace per store, the one connecting it now: any other
        // loses it first, under the store's lock, so two connects of one
        // store never both keep it. This also takes our token lock.
        await lockZidStore(tx, storeId);
        const takeovers = await takeOverZidStore(
          tx,
          state.workspaceId,
          storeId,
        );
        // A reconnect to another store must not leave the old marker, nor
        // the old store's products, behind.
        const replaced = (await isConnectedToOtherZidStore(
          tx,
          state.workspaceId,
          storeId,
        ))
          ? await removeZidConnection(tx, state.workspaceId)
          : null;
        await deleteZidSecrets(tx, state.workspaceId);
        await storeZidTokens(tx, state.workspaceId, tokens, userId);
        await upsertSecret(tx, {
          workspaceId: state.workspaceId,
          name: ZID_STORE_ID_SECRET,
          value: storeId,
          userId,
        });
        await upsertSecret(tx, {
          workspaceId: state.workspaceId,
          name: zidStoreMarker(storeId),
          value: storeId,
          userId,
        });
        // Takes the audit chains, sorted, before the trial claim (#736).
        await recordZidStoreTakeovers(tx, state.workspaceId, takeovers);
        // A store that already had a trial does not get another (#669).
        const trialEnded = await claimTrialIdentity(tx, state.workspaceId, {
          kind: "zid",
          id: storeId,
        });
        await recordAuditEvent(
          {
            workspaceId: state.workspaceId,
            actorType: "user",
            actorId: userId,
            action: "integration.zid_connected",
            resourceType: "integration",
            resourceId: storeId,
            ...extractRequestAuditMeta(c),
            diff: {
              storeId,
              ...(replaced ? { replaced } : {}),
              ...(trialEnded ? { trialEnded } : {}),
            },
          },
          tx,
        );
      });

      // Product changes re-read the synced catalog; orders send the mapped
      // WhatsApp templates (#633). Best effort: the daily sync and the
      // card's sync button read the store without them, and saving an
      // order mapping subscribes the order events again.
      if (env.ZID_WEBHOOK_SECRET) {
        try {
          const refused = await subscribeZidWebhooks({
            ...tokens,
            storeId,
            targetUrl: `${config.baseUrl}${ZID_WEBHOOK_PATH}`,
            webhookSecret: env.ZID_WEBHOOK_SECRET,
            events: [...ZID_PRODUCT_EVENTS, ...ZID_ORDER_EVENTS],
          });
          if (refused.length > 0) {
            logger.warn({ refused }, "Zid refused some webhook subscriptions");
          }
        } catch (error) {
          logger.warn(
            { errorName: error instanceof Error ? error.name : "Error" },
            "Zid webhook subscription failed",
          );
        }
      }

      // Back to the card the install started from.
      const [workspace] = await db
        .select({ slug: organization.slug })
        .from(organization)
        .where(eq(organization.id, state.workspaceId))
        .limit(1);
      const target = workspace?.slug
        ? `/dashboard/${encodeURIComponent(workspace.slug)}/settings/integrations`
        : "/dashboard";
      return c.redirect(`${config.baseUrl}${target}?zid=connected`, 302);
    },
  )
  .post("/webhook", async (c) => {
    if (!env.ZID_WEBHOOK_SECRET) {
      throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
        code: "zid.unconfigured",
        message: "Zid webhook secret is not configured",
      });
    }
    if (
      !verifyZidWebhookAuthorization(
        c.req.header("authorization"),
        env.ZID_WEBHOOK_SECRET,
      )
    ) {
      throw new HttpException(HttpStatusCode.UNAUTHORIZED, {
        code: "zid.invalid_signature",
        message: "Zid webhook authorization is invalid",
      });
    }

    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      payload = null;
    }
    const parsed = webhookSchema.safeParse(payload);
    const query = webhookQuerySchema.safeParse(c.req.query());
    if (!parsed.success || !query.success) {
      throw new HttpException(HttpStatusCode.BAD_REQUEST, {
        code: "zid.invalid_payload",
        message: "Zid webhook payload is invalid",
      });
    }
    const event = parsed.data.event_name ?? query.data.event ?? "";
    const storeId = parsed.data.store_id ?? query.data.store;
    const isProductEvent = isZidProductEventName(event);
    // The store the webhook was registered for (on its URL); a body naming
    // another store is not an order event of it.
    const orderStore = query.data.store ?? storeId;
    const orderEvent = orderStore
      ? parseZidOrderEvent(event, orderStore, payload)
      : null;
    // Other events, and any without a store, are acknowledged so Zid does
    // not retry them (repeated failures would mark the webhook broken).
    if (
      !storeId ||
      (!isProductEvent && !orderEvent && event !== ZID_UNINSTALL_EVENT)
    ) {
      return c.json({ ok: true });
    }

    try {
      if (orderEvent) {
        // New and shipped orders send the WhatsApp template the workspace
        // connected to the store mapped to them, once per event. The
        // marker stays share-locked until the send is logged: a removal in
        // flight is waited for, and then there is no owner.
        const workspaces = await db.transaction(async (tx) => {
          const owners = await findZidStoreOwners(tx, orderEvent.storeId, {
            share: true,
          });
          for (const { workspaceId } of owners) {
            await dispatchZidOrderEvent(tx, workspaceId, orderEvent);
          }
          return owners.length;
        });
        logger.info({ event, workspaces }, "Zid order webhook handled");
        return c.json({ ok: true });
      }

      if (isProductEvent) {
        // A product hidden, deleted or changed: the synced catalog is read
        // again shortly (once per burst of changes). Plan, spend and
        // storage are checked first, on the pool, never inside the
        // transaction.
        const allowed = new Set<string>();
        for (const owner of await findZidStoreOwners(db, storeId)) {
          if (await canQueueZidProductResync(owner.workspaceId)) {
            allowed.add(owner.workspaceId);
          }
        }
        const requested =
          allowed.size === 0
            ? 0
            : await db.transaction(async (tx) => {
                const owners = await findZidStoreOwners(tx, storeId, {
                  share: true,
                });
                let count = 0;
                for (const owner of owners) {
                  // One that connected the store since has nothing synced.
                  if (!allowed.has(owner.workspaceId)) continue;
                  count += await requestZidProductResync(tx, owner.workspaceId);
                }
                return count;
              });
        logger.info({ event, requested }, "Zid product webhook handled");
        return c.json({ ok: true });
      }

      // Zid revokes every token of the store on uninstall. A connection
      // whose tokens still read the store is newer than this delivery (a
      // late retry after a reinstall) and is kept. Checked on the pool,
      // before any lock.
      // Keyed by when the connection was made: a reconnect while this
      // check runs is a new connection, kept below.
      const uninstalled = new Map<string, number>();
      for (const owner of await findZidStoreOwners(db, storeId)) {
        if (!(await isStillInstalled(owner.workspaceId, storeId))) {
          uninstalled.set(owner.workspaceId, owner.connectedAt.getTime());
        }
      }
      if (uninstalled.size === 0) return c.json({ ok: true });
      await db.transaction(async (tx) => {
        // Under the store's lock, as a connect: never half of one.
        await lockZidStore(tx, storeId);
        // Read under the owners' token locks: one that moved to another
        // store meanwhile keeps that connection.
        const owners = await lockZidStoreOwners(tx, storeId);
        for (const { workspaceId, connectedAt } of owners) {
          if (uninstalled.get(workspaceId) !== connectedAt.getTime()) continue;
          // Tokens and the synced catalog.
          const removed = await removeZidConnection(tx, workspaceId);
          await recordAuditEvent(
            {
              workspaceId,
              actorType: "webhook",
              action: "integration.zid_uninstalled",
              resourceType: "integration",
              resourceId: storeId,
              diff: { storeId, ...removed },
            },
            tx,
          );
        }
      });
      return c.json({ ok: true });
    } catch (error) {
      throw webhookFailure(error);
    }
  });

/**
 * Makes sure the connected Zid store sends its order webhooks (#633), when
 * an order event template is saved: a store connected before order events
 * existed, or whose subscription failed, starts sending. Safe to repeat.
 */
export async function ensureZidOrderWebhooks(
  workspaceId: string,
): Promise<StoreEventsStatus> {
  if (!(await isZidConnected(workspaceId))) return "not_connected";
  try {
    const config = getZidConfig();
    if (!env.ZID_WEBHOOK_SECRET) return "failed";
    const credentials = await getZidCredentials(workspaceId);
    const refused = await subscribeZidWebhooks({
      ...credentials,
      targetUrl: `${config.baseUrl}${ZID_WEBHOOK_PATH}`,
      webhookSecret: env.ZID_WEBHOOK_SECRET,
      events: ZID_ORDER_EVENTS,
    });
    if (refused.length === 0) return "subscribed";
    logger.warn({ refused }, "Zid refused an order webhook subscription");
    return "failed";
  } catch (error) {
    logger.warn(
      { errorName: error instanceof Error ? error.name : "Error" },
      "Zid order webhook subscription failed",
    );
    return "failed";
  }
}

/**
 * Whether the workspace's stored tokens still read the store. Only Zid
 * rejecting the tokens means uninstalled: any other failure (an outage, a
 * timeout) throws, so the delivery fails and Zid retries it later.
 */
async function isStillInstalled(
  workspaceId: string,
  storeId: string,
): Promise<boolean> {
  const credentials = await readZidCredentials(workspaceId);
  if (!credentials) return false;
  try {
    const profile = await fetchZidStoreProfile(credentials);
    return profile.id === storeId;
  } catch (error) {
    if (error instanceof HttpException && error.code === "zid.unauthorized") {
      return false;
    }
    throw error;
  }
}

/**
 * A failed delivery as a bare 500 (Zid retries it). Only the error's name
 * and code are logged: a failed query's message carries its parameters.
 */
function webhookFailure(error: unknown): HttpException {
  if (error instanceof HttpException) return error;
  const cause = error instanceof Error ? error.cause : undefined;
  const code = [error, cause]
    .map((value) =>
      typeof value === "object" &&
      value !== null &&
      "code" in value &&
      typeof value.code === "string"
        ? value.code
        : null,
    )
    .find((value) => value !== null);
  logger.error(
    {
      errorName: error instanceof Error ? error.name : typeof error,
      code: code ?? null,
    },
    "Zid webhook failed",
  );
  return new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
    code: "zid.webhook_failed",
    message: "Zid webhook could not be handled",
  });
}

const syncSchema = z.object({ agentId: z.string().trim().min(1).max(128) });

/** Workspace-scoped Zid endpoints: /organizations/:id/integrations/zid */
export const zidRouter = new Hono()
  .use(enforceAuth)
  .use((c, next) =>
    enforceOrganizationPermission({
      organizationId: c.req.param("id"),
      permissions: { agent: ["tools"] },
    })(c, next),
  )
  // The dashboard card: connection and synced stores.
  .get("/", async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const [connectedAt, sources] = await Promise.all([
      zidConnectedAt(workspaceId),
      listZidSources(workspaceId),
    ]);
    return c.json({
      configured: isZidConfigured(),
      connected: connectedAt !== null,
      connectedAt,
      sources,
    });
  })
  .post("/install", (c) => {
    const config = getZidConfig();
    const state = createZidState(
      { workspaceId: c.req.param("id") ?? "", userId: c.var.user.id },
      config.clientSecret,
    );
    const url = buildZidInstallUrl({
      clientId: config.clientId,
      redirectUri: `${config.baseUrl}${ZID_CALLBACK_PATH}`,
      state,
    });
    return c.json({ url });
  })
  // Reads the store into the agent's knowledge (the worker does the work).
  .post("/sync", validate("json", syncSchema), async (c) => {
    const queued = await queueZidCatalogSync({
      workspaceId: c.req.param("id") ?? "",
      agentId: c.req.valid("json").agentId,
      userId: c.var.user.id,
      auditMeta: extractRequestAuditMeta(c),
    });
    return c.json(queued, 202);
  })
  .post("/orders/lookup", validate("json", orderLookupSchema), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const body = c.req.valid("json");
    const credentials = await getZidCredentials(workspaceId);
    const order = await lookupZidOrder({
      ...credentials,
      orderNumber: body.orderNumber,
      phone: body.phone,
    });
    if (!order) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "zid.order_not_found",
        message: "No matching order was found",
      });
    }
    return c.json({ order });
  })
  .delete("/", async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    await db.transaction(async (tx) => {
      // Tokens and the synced catalog.
      const removed = await removeZidConnection(tx, workspaceId);
      await recordAuditEvent(
        {
          workspaceId,
          actorType: "user",
          actorId: c.var.user.id,
          action: "integration.zid_disconnected",
          resourceType: "integration",
          resourceId: workspaceId,
          ...extractRequestAuditMeta(c),
          diff: { ...removed },
        },
        tx,
      );
    });
    return c.json({ ok: true });
  });
