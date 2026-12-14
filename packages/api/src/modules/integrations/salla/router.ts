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
import { handleSallaCartEvent, parseSallaCartEvent } from "./cart-events";
import {
  findSallaMerchantOwners,
  getSallaAccessToken,
  getSallaConfig,
  isConnectedToOtherStore,
  isSallaConfigured,
  lockSallaMerchant,
  lockSallaMerchantOwners,
  removeSallaConnection,
  sallaConnectedAt,
  storeTokens,
  recordSallaMerchantTakeovers,
  takeOverSallaMerchant,
  upsertSecret,
  deleteSallaSecrets,
} from "./connection";
import {
  isSallaStoreEventName,
  listSallaStoreEvents,
  parseSallaStoreEvent,
  storeSallaStoreEvent,
} from "./events";
import { dispatchSallaOrderEvent, parseSallaOrderEvent } from "./order-events";
import {
  buildSallaInstallUrl,
  createSallaState,
  exchangeSallaCode,
  fetchSallaMerchantId,
  lookupSallaOrder,
  SALLA_MERCHANT_ID_SECRET,
  sallaMerchantMarker,
  verifySallaState,
  verifySallaWebhookSignature,
} from "./service";
import {
  canQueueSallaProductResync,
  isSallaProductEventName,
  listSallaSources,
  queueSallaCatalogSync,
  requestSallaProductResync,
} from "./sync";

const CALLBACK_PATH = "/api/integrations/salla/callback";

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

const webhookSchema = z
  .object({
    event: z.string(),
    merchant: z.union([z.number(), z.string()]),
    created_at: z.string().optional(),
  })
  .loose();

/** Epoch ms of a Salla event's `created_at`, or null when absent or unreadable. */
function parseSallaEventTime(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Public Salla endpoints under /api/integrations/salla:
 * - GET /callback: OAuth redirect (signed-in user who started the install)
 * - POST /webhook: Salla app events, verified by signature
 */
export const sallaPublicRouter = new Hono()
  .get(
    "/callback",
    enforceAuth,
    (c, next) => {
      const config = getSallaConfig();
      const parsed = callbackQuerySchema.safeParse(c.req.query());
      if (!parsed.success) {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "salla.invalid_callback",
          message: "Salla callback is missing code or state",
        });
      }
      const state = verifySallaState(parsed.data.state, config.clientSecret);
      return enforceOrganizationPermission({
        organizationId: state.workspaceId,
        permissions: { agent: ["tools"] },
      })(c, next);
    },
    async (c) => {
      const config = getSallaConfig();
      const { code, state: rawState } = callbackQuerySchema.parse(
        c.req.query(),
      );
      const state = verifySallaState(rawState, config.clientSecret);
      const userId = c.var.user.id;
      if (state.userId !== userId) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "salla.invalid_state",
          message: "Salla OAuth was started by a different user",
        });
      }

      const tokens = await exchangeSallaCode({
        code,
        redirectUri: `${config.baseUrl}${CALLBACK_PATH}`,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
      });
      const merchantId = await fetchSallaMerchantId(tokens.accessToken);

      await db.transaction(async (tx) => {
        // One workspace per store, the one connecting it now: any other
        // loses it first, under the store's lock, so two connects of one
        // store never both keep it. This also takes our token lock.
        await lockSallaMerchant(tx, merchantId);
        const takeovers = await takeOverSallaMerchant(
          tx,
          state.workspaceId,
          merchantId,
        );
        // A reconnect to another store must not leave the old marker, nor
        // the old store's products and customers, behind.
        const replaced = (await isConnectedToOtherStore(
          tx,
          state.workspaceId,
          merchantId,
        ))
          ? await removeSallaConnection(tx, state.workspaceId)
          : null;
        await deleteSallaSecrets(tx, state.workspaceId);
        await storeTokens(tx, state.workspaceId, tokens, userId);
        await upsertSecret(tx, {
          workspaceId: state.workspaceId,
          name: SALLA_MERCHANT_ID_SECRET,
          value: merchantId,
          userId,
        });
        await upsertSecret(tx, {
          workspaceId: state.workspaceId,
          name: sallaMerchantMarker(merchantId),
          value: merchantId,
          userId,
        });
        // Takes the audit chains, sorted, before the trial claim (#736).
        await recordSallaMerchantTakeovers(tx, state.workspaceId, takeovers);
        // A store that already had a trial does not get another (#669).
        const trialEnded = await claimTrialIdentity(tx, state.workspaceId, {
          kind: "salla",
          id: merchantId,
        });
        await recordAuditEvent(
          {
            workspaceId: state.workspaceId,
            actorType: "user",
            actorId: userId,
            action: "integration.salla_connected",
            resourceType: "integration",
            resourceId: merchantId,
            ...extractRequestAuditMeta(c),
            diff: {
              merchantId,
              ...(replaced ? { replaced } : {}),
              ...(trialEnded ? { trialEnded } : {}),
            },
          },
          tx,
        );
      });

      // Back to the card the install started from.
      const [workspace] = await db
        .select({ slug: organization.slug })
        .from(organization)
        .where(eq(organization.id, state.workspaceId))
        .limit(1);
      const target = workspace?.slug
        ? `/dashboard/${encodeURIComponent(workspace.slug)}/settings/integrations`
        : "/dashboard";
      return c.redirect(`${config.baseUrl}${target}?salla=connected`, 302);
    },
  )
  .post("/webhook", async (c) => {
    if (!env.SALLA_WEBHOOK_SECRET) {
      throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
        code: "salla.unconfigured",
        message: "Salla webhook secret is not configured",
      });
    }
    const rawBody = await c.req.text();
    if (
      !verifySallaWebhookSignature(
        rawBody,
        c.req.header("x-salla-signature"),
        env.SALLA_WEBHOOK_SECRET,
      )
    ) {
      throw new HttpException(HttpStatusCode.UNAUTHORIZED, {
        code: "salla.invalid_signature",
        message: "Salla webhook signature is invalid",
      });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      payload = null;
    }
    const parsed = webhookSchema.safeParse(payload);
    if (!parsed.success) {
      throw new HttpException(HttpStatusCode.BAD_REQUEST, {
        code: "salla.invalid_payload",
        message: "Salla webhook payload is invalid",
      });
    }

    const { event } = parsed.data;
    const isStoreEvent = isSallaStoreEventName(event);
    const orderEvent = parseSallaOrderEvent(payload);
    const cartEvent = parseSallaCartEvent(payload);
    const isProductEvent = isSallaProductEventName(event);
    // Other events are acknowledged so Salla does not retry them.
    if (
      !isStoreEvent &&
      !orderEvent &&
      !cartEvent &&
      !isProductEvent &&
      event !== "app.uninstalled"
    ) {
      return c.json({ ok: true });
    }

    const merchantId = String(parsed.data.merchant);
    try {
      if (isStoreEvent || orderEvent || cartEvent) {
        // New orders and abandoned carts: kept for the workspace connected
        // to the store, one row per order or cart (a retry updates it).
        // New and shipped orders also send the WhatsApp template the
        // workspace mapped to them (#532), once per event.
        const record = isStoreEvent ? parseSallaStoreEvent(payload) : null;
        const workspaces = await db.transaction(async (tx) => {
          // The marker stays share-locked until the rows are written: a
          // removal in flight is waited for, and then there is no owner.
          const owners = await findSallaMerchantOwners(tx, merchantId, {
            share: true,
          });
          if (record) {
            await storeSallaStoreEvent(
              tx,
              owners.map((owner) => owner.workspaceId),
              record,
            );
          }
          if (orderEvent) {
            for (const { workspaceId } of owners) {
              await dispatchSallaOrderEvent(tx, workspaceId, orderEvent);
            }
          }
          // Abandoned carts wait for the owner's reminder delay (#535).
          if (cartEvent) {
            for (const { workspaceId } of owners) {
              await handleSallaCartEvent(tx, workspaceId, cartEvent);
            }
          }
          return owners.length;
        });
        logger.info({ event, workspaces }, "Salla store webhook handled");
        return c.json({ ok: true });
      }

      if (isProductEvent) {
        // A product hidden, deleted or changed: the synced catalog is read
        // again shortly (once per burst of changes): the webhook only asks
        // (see requestSallaProductResync). Plan, spend and storage
        // are checked first, on the pool, never inside the transaction.
        const allowed = new Set<string>();
        for (const owner of await findSallaMerchantOwners(db, merchantId)) {
          if (await canQueueSallaProductResync(owner.workspaceId)) {
            allowed.add(owner.workspaceId);
          }
        }
        const requested =
          allowed.size === 0
            ? 0
            : await db.transaction(async (tx) => {
                const owners = await findSallaMerchantOwners(tx, merchantId, {
                  share: true,
                });
                let count = 0;
                for (const owner of owners) {
                  // One that connected the store since has nothing synced.
                  if (!allowed.has(owner.workspaceId)) continue;
                  count += await requestSallaProductResync(
                    tx,
                    owner.workspaceId,
                  );
                }
                return count;
              });
        logger.info({ event, requested }, "Salla product webhook handled");
        return c.json({ ok: true });
      }

      const eventAt = parseSallaEventTime(parsed.data.created_at);
      await db.transaction(async (tx) => {
        // Under the store's lock, as a connect: never half of one.
        await lockSallaMerchant(tx, merchantId);
        // Read under the owners' token locks: one that moved to another
        // store meanwhile keeps that connection.
        const owners = await lockSallaMerchantOwners(tx, merchantId);
        for (const { workspaceId, connectedAt } of owners) {
          // The marker is re-created on every (re)connect, so an uninstall
          // that happened before it is a late or replayed delivery for an
          // old install.
          if (eventAt !== null && eventAt <= connectedAt.getTime()) {
            continue;
          }
          // Tokens, the synced catalog and the stored store events.
          const removed = await removeSallaConnection(tx, workspaceId);
          await recordAuditEvent(
            {
              workspaceId,
              actorType: "webhook",
              action: "integration.salla_uninstalled",
              resourceType: "integration",
              resourceId: merchantId,
              diff: { merchantId, ...removed },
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
 * A failed delivery as a bare 500 (Salla retries it). Only the error's name
 * and code are logged: a failed query's message carries its parameters,
 * which can hold a customer's name, phone or email.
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
    "Salla webhook failed",
  );
  return new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
    code: "salla.webhook_failed",
    message: "Salla webhook could not be handled",
  });
}

const syncSchema = z.object({ agentId: z.string().trim().min(1).max(128) });

const eventsQuerySchema = z.object({
  type: z.enum(["order_created", "cart_abandoned"]).optional(),
});

/** Workspace-scoped Salla endpoints: /organizations/:id/integrations/salla */
export const sallaRouter = new Hono()
  .use(enforceAuth)
  .use((c, next) =>
    enforceOrganizationPermission({
      organizationId: c.req.param("id"),
      permissions: { agent: ["tools"] },
    })(c, next),
  )
  // The dashboard card: connection, synced stores and stored events.
  .get("/", async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const connectedAt = await sallaConnectedAt(workspaceId);
    const [sources, recent] = await Promise.all([
      listSallaSources(workspaceId),
      listSallaStoreEvents(workspaceId, { limit: 1 }),
    ]);
    return c.json({
      configured: isSallaConfigured(),
      connected: connectedAt !== null,
      connectedAt,
      sources,
      lastEventAt: recent[0]?.occurredAt ?? null,
    });
  })
  .post("/install", (c) => {
    const config = getSallaConfig();
    const state = createSallaState(
      { workspaceId: c.req.param("id") ?? "", userId: c.var.user.id },
      config.clientSecret,
    );
    const url = buildSallaInstallUrl({
      clientId: config.clientId,
      redirectUri: `${config.baseUrl}${CALLBACK_PATH}`,
      state,
    });
    return c.json({ url });
  })
  // Reads the store into the agent's knowledge (the worker does the work).
  .post("/sync", validate("json", syncSchema), async (c) => {
    const queued = await queueSallaCatalogSync({
      workspaceId: c.req.param("id") ?? "",
      agentId: c.req.valid("json").agentId,
      userId: c.var.user.id,
      auditMeta: extractRequestAuditMeta(c),
    });
    return c.json(queued, 202);
  })
  .get("/events", validate("query", eventsQuerySchema), async (c) => {
    const events = await listSallaStoreEvents(c.req.param("id") ?? "", {
      type: c.req.valid("query").type,
    });
    return c.json({ events });
  })
  .post("/orders/lookup", validate("json", orderLookupSchema), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const body = c.req.valid("json");
    const accessToken = await getSallaAccessToken(workspaceId);
    const order = await lookupSallaOrder({
      accessToken,
      orderNumber: body.orderNumber,
      phone: body.phone,
    });
    if (!order) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "salla.order_not_found",
        message: "No matching order was found",
      });
    }
    return c.json({ order });
  })
  .delete("/", async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    await db.transaction(async (tx) => {
      // Tokens, the synced catalog and the stored store events.
      const removed = await removeSallaConnection(tx, workspaceId);
      await recordAuditEvent(
        {
          workspaceId,
          actorType: "user",
          actorId: c.var.user.id,
          action: "integration.salla_disconnected",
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
