import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";
import { and, desc, eq } from "@workspace/db";
import { channelConnection } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode, NodeEnv } from "@workspace/shared/constants";
import { generateId, HttpException } from "@workspace/shared/utils";

import { env } from "../../env";
import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUserOnWrites,
  validate,
} from "../../middleware";
import {
  checkAndConsumeRateLimits,
  throwRateLimitExceeded,
} from "../abuse/rate-limiter";
import { extractRequestAuditMeta, recordAuditEvent } from "../audit/service";
import { claimTrialIdentities } from "../billing/trial-identity";
import { assertAgentInWorkspace } from "../chat/service";
import { isSallaConnected } from "../integrations/salla/connection";
import { shopifyTopicsOf } from "../integrations/shopify/cart-events";
import { ensureShopifyOrderWebhooks } from "../integrations/shopify/router";
import { ensureZidOrderWebhooks } from "../integrations/zid/router";
import {
  abandonedCartReport,
  abandonedCartSettingsSchema,
  getAbandonedCartSettings,
  saveAbandonedCartSettings,
} from "./abandoned-carts";
import { whatsappBetaGate } from "./beta-gate";
import {
  cancelCampaign,
  createCampaign,
  createCampaignSchema,
  getCampaign,
  listCampaigns,
  messagingLimitSchema,
} from "./campaigns";
import {
  deleteEventTemplate,
  listEventSends,
  listEventTemplates,
  upsertEventTemplate,
  upsertEventTemplateSchema,
} from "./event-templates";
import { verifyWhatsAppNumber } from "./graph-provider";
import { decryptAccessToken } from "./outbox";
import {
  encryptConnectionSecret,
  hashVerifyToken,
  simulateInboundMessage,
} from "./service";
import { listStuckWhatsAppSends } from "./stuck-sends";
import {
  createTemplate,
  createTemplateSchema,
  deleteTemplate,
  listTemplates,
  updateTemplate,
  updateTemplateSchema,
} from "./templates";

import type { TrialIdentity } from "../billing/trial-identity";
import type { User } from "@workspace/auth";
import type { StoreEventsStatus } from "@workspace/shared/constants";
import type { Context, Next } from "hono";

const metaId = z
  .string()
  .trim()
  .regex(/^\d{5,32}$/, "Must be a numeric Meta id");

const secretValue = z
  .string()
  .min(8)
  .max(4096)
  .refine(
    (val) => !/[\r\n\0]/.test(val),
    "Secret value cannot contain newline or null control characters",
  );

const verifyToken = z
  .string()
  .trim()
  .min(16)
  .max(256)
  .regex(/^[\x21-\x7E]+$/, "Verify token must be printable ASCII");

const createConnectionSchema = z.object({
  agentId: z.string().trim().min(1).max(128),
  phoneNumberId: metaId,
  wabaId: metaId.optional(),
  displayPhoneNumber: z.string().trim().max(32).optional(),
  accessToken: secretValue.optional(),
  appSecret: secretValue.optional(),
  /** Generated (and returned once) when omitted. */
  verifyToken: verifyToken.optional(),
  sandbox: z.boolean().default(false),
});

const updateConnectionSchema = z
  .object({
    agentId: z.string().trim().min(1).max(128).optional(),
    wabaId: metaId.nullable().optional(),
    displayPhoneNumber: z.string().trim().max(32).nullable().optional(),
    accessToken: secretValue.optional(),
    appSecret: secretValue.optional(),
    verifyToken: verifyToken.optional(),
    /** Issues a new random verify token (returned once). */
    regenerateVerifyToken: z.literal(true).optional(),
    sandbox: z.boolean().optional(),
    status: z.enum(["pending", "connected", "disabled"]).optional(),
    /** Meta's messaging limit tier of this number; null = unlimited. */
    messagingLimit: messagingLimitSchema.optional(),
  })
  .refine((v) => Object.values(v).some((field) => field !== undefined), {
    message: "Nothing to update",
  });

const simulateSchema = z.object({
  connectionId: z.string().trim().min(1).max(128),
  from: z
    .string()
    .trim()
    .regex(/^\+?\d{6,20}$/, "Invalid phone number"),
  text: z.string().trim().min(1).max(4096),
  profileName: z.string().trim().max(100).optional(),
});

const SIMULATIONS_PER_USER_PER_MINUTE = 10;

// ---------------------------------------------------------------------------
// Simulator gate
// ---------------------------------------------------------------------------

let simulatorEnabledTestOverride: boolean | null = null;

/** Never in production; elsewhere only with WHATSAPP_SIMULATOR_ENABLED=true. */
export function isWhatsAppSimulatorAllowed(
  nodeEnv: string,
  flag: boolean | undefined,
): boolean {
  return nodeEnv !== NodeEnv.PRODUCTION && flag === true;
}

/** Test hook; ignored in production (the gate itself also refuses there). */
export function setWhatsAppSimulatorEnabledForTest(value: boolean | null) {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) return;
  simulatorEnabledTestOverride = value;
}

function isSimulatorEnabled(): boolean {
  return isWhatsAppSimulatorAllowed(
    env.NODE_ENV,
    simulatorEnabledTestOverride ?? env.WHATSAPP_SIMULATOR_ENABLED,
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type ConnectionRow = typeof channelConnection.$inferSelect;

const adminOnly = <P extends string>(
  c: Context<{ Variables: { user: User } }, P>,
  next: Next,
) =>
  enforceMembership({
    organizationId: c.req.param("id") ?? "",
    role: MemberRole.ADMIN,
  })(c, next);

const memberOnly = <P extends string>(
  c: Context<{ Variables: { user: User } }, P>,
  next: Next,
) =>
  enforceMembership({
    organizationId: c.req.param("id") ?? "",
    role: MemberRole.MEMBER,
  })(c, next);

function templateActor(c: Context<{ Variables: { user: User } }>) {
  return {
    workspaceId: c.req.param("id") ?? "",
    userId: c.var.user.id,
    ...extractRequestAuditMeta(c),
  };
}

/** Never exposes credentials: only whether each one is set. */
function serializeConnection(row: ConnectionRow) {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    agentId: row.agentId,
    phoneNumberId: row.phoneNumberId,
    wabaId: row.wabaId,
    displayPhoneNumber: row.displayPhoneNumber,
    sandbox: row.sandbox,
    messagingLimit: row.messagingLimit,
    hasAccessToken: row.accessTokenEncrypted !== null,
    hasAppSecret: row.appSecretEncrypted !== null,
    hasVerifyToken: row.verifyTokenHash !== null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function generateVerifyToken(): string {
  return randomBytes(24).toString("base64url");
}

/** Maps a unique violation to its 409; rethrows anything else. */
function rethrowConflict(error: unknown): never {
  const cause = (
    error as { cause?: { code?: unknown; constraint_name?: unknown } } | null
  )?.cause;
  if (cause?.code !== "23505") throw error;
  if (cause.constraint_name === "channel_connection_verify_token_hash_idx") {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "whatsapp.verify_token_taken",
      message: "Choose a different verify token",
    });
  }
  throw new HttpException(HttpStatusCode.CONFLICT, {
    code: "whatsapp.phone_number_taken",
    message: "This WhatsApp phone number is already connected",
  });
}

/**
 * The trial keys of a live number the token was proven to control (#669):
 * its phone number id and, when Meta gives one, its E.164 number. None for
 * a test number, a missing token or a failed Graph check.
 */
async function verifiedTrialIdentities(input: {
  sandbox: boolean;
  phoneNumberId: string;
  accessToken: string | null | undefined;
}): Promise<TrialIdentity[]> {
  if (input.sandbox || !input.accessToken) return [];
  const verified = await verifyWhatsAppNumber({
    phoneNumberId: input.phoneNumberId,
    accessToken: input.accessToken,
  });
  if (!verified) return [];
  return [
    { kind: "whatsapp", id: verified.phoneNumberId },
    ...(verified.e164
      ? [{ kind: "whatsapp_phone" as const, id: verified.e164 }]
      : []),
  ];
}

async function findConnection(workspaceId: string, connectionId: string) {
  const [row] = await db
    .select()
    .from(channelConnection)
    .where(
      and(
        eq(channelConnection.id, connectionId),
        eq(channelConnection.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "WhatsApp connection not found",
    });
  }
  return row;
}

// ---------------------------------------------------------------------------
// Router: /api/organizations/:id/whatsapp
// ---------------------------------------------------------------------------

export const whatsappRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth, enforceVerifiedUserOnWrites, whatsappBetaGate)
  .get("/connections", adminOnly, async (c) => {
    const rows = await db
      .select()
      .from(channelConnection)
      .where(eq(channelConnection.workspaceId, c.req.param("id") ?? ""))
      .orderBy(desc(channelConnection.createdAt));
    return c.json({
      connections: rows.map(serializeConnection),
      // Lets the UI show the test tool only where the simulate route exists.
      simulatorEnabled: isSimulatorEnabled(),
    });
  })
  .post(
    "/connections",
    adminOnly,
    validate("json", createConnectionSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");
      await assertAgentInWorkspace(workspaceId, body.agentId);

      // Checked with Meta before the transaction: no network call holds it.
      const trialIdentities = await verifiedTrialIdentities({
        sandbox: body.sandbox,
        phoneNumberId: body.phoneNumberId,
        accessToken: body.accessToken,
      });
      const id = generateId();
      const plainVerifyToken = body.verifyToken ?? generateVerifyToken();
      const created = await db
        .transaction(async (tx) => {
          const [row] = await tx
            .insert(channelConnection)
            .values({
              id,
              workspaceId,
              type: "whatsapp",
              status: "pending",
              agentId: body.agentId,
              phoneNumberId: body.phoneNumberId,
              wabaId: body.wabaId ?? null,
              displayPhoneNumber: body.displayPhoneNumber ?? null,
              verifyTokenHash: hashVerifyToken(plainVerifyToken),
              accessTokenEncrypted: body.accessToken
                ? encryptConnectionSecret(
                    workspaceId,
                    id,
                    "access_token",
                    body.accessToken,
                  )
                : null,
              appSecretEncrypted: body.appSecret
                ? encryptConnectionSecret(
                    workspaceId,
                    id,
                    "app_secret",
                    body.appSecret,
                  )
                : null,
              sandbox: body.sandbox,
              createdBy: userId,
            })
            .returning();
          if (!row) throw new Error("Failed to create WhatsApp connection");
          // A number that already had a trial does not get another (#669).
          const trialEnded = await claimTrialIdentities(
            tx,
            workspaceId,
            trialIdentities,
          );

          await recordAuditEvent(
            {
              workspaceId,
              actorType: "user",
              actorId: userId,
              action: "whatsapp.connection_created",
              resourceType: "channel_connection",
              resourceId: row.id,
              ...extractRequestAuditMeta(c),
              diff: {
                agentId: row.agentId,
                phoneNumberId: row.phoneNumberId,
                sandbox: row.sandbox,
                hasAccessToken: row.accessTokenEncrypted !== null,
                hasAppSecret: row.appSecretEncrypted !== null,
                ...(trialEnded ? { trialEnded } : {}),
              },
            },
            tx,
          );
          return row;
        })
        .catch(rethrowConflict);

      return c.json(
        {
          connection: serializeConnection(created),
          // Shown once: only its hash is stored.
          verifyToken: plainVerifyToken,
        },
        201,
      );
    },
  )
  .patch(
    "/connections/:connectionId",
    adminOnly,
    validate("json", updateConnectionSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");
      const existing = await findConnection(
        workspaceId,
        c.req.param("connectionId"),
      );
      if (body.agentId) await assertAgentInWorkspace(workspaceId, body.agentId);

      const newVerifyToken =
        body.verifyToken ??
        (body.regenerateVerifyToken ? generateVerifyToken() : undefined);

      // A token added or a test number made live: checked with Meta first.
      const isGoingLive = existing.sandbox && body.sandbox === false;
      const trialIdentities =
        body.accessToken || isGoingLive
          ? await verifiedTrialIdentities({
              sandbox: body.sandbox ?? existing.sandbox,
              phoneNumberId: existing.phoneNumberId,
              accessToken: body.accessToken ?? decryptAccessToken(existing),
            })
          : [];
      const updated = await db
        .transaction(async (tx) => {
          const [row] = await tx
            .update(channelConnection)
            .set({
              ...(body.agentId !== undefined ? { agentId: body.agentId } : {}),
              ...(body.wabaId !== undefined ? { wabaId: body.wabaId } : {}),
              ...(body.displayPhoneNumber !== undefined
                ? { displayPhoneNumber: body.displayPhoneNumber }
                : {}),
              ...(body.sandbox !== undefined ? { sandbox: body.sandbox } : {}),
              ...(body.status !== undefined ? { status: body.status } : {}),
              ...(body.messagingLimit !== undefined
                ? { messagingLimit: body.messagingLimit }
                : {}),
              ...(newVerifyToken
                ? { verifyTokenHash: hashVerifyToken(newVerifyToken) }
                : {}),
              ...(body.accessToken
                ? {
                    accessTokenEncrypted: encryptConnectionSecret(
                      workspaceId,
                      existing.id,
                      "access_token",
                      body.accessToken,
                    ),
                  }
                : {}),
              ...(body.appSecret
                ? {
                    appSecretEncrypted: encryptConnectionSecret(
                      workspaceId,
                      existing.id,
                      "app_secret",
                      body.appSecret,
                    ),
                  }
                : {}),
            })
            .where(
              and(
                eq(channelConnection.id, existing.id),
                eq(channelConnection.workspaceId, workspaceId),
              ),
            )
            .returning();
          if (!row) throw new Error("Failed to update WhatsApp connection");
          // A live number with a new or first proven token is keyed (#669).
          const trialEnded = row.sandbox
            ? false
            : await claimTrialIdentities(tx, workspaceId, trialIdentities);

          await recordAuditEvent(
            {
              workspaceId,
              actorType: "user",
              actorId: userId,
              action:
                body.status === "disabled" && existing.status !== "disabled"
                  ? "whatsapp.connection_disabled"
                  : "whatsapp.connection_updated",
              resourceType: "channel_connection",
              resourceId: row.id,
              ...extractRequestAuditMeta(c),
              diff: {
                from: {
                  agentId: existing.agentId,
                  status: existing.status,
                  sandbox: existing.sandbox,
                  messagingLimit: existing.messagingLimit,
                },
                to: {
                  agentId: row.agentId,
                  status: row.status,
                  sandbox: row.sandbox,
                  messagingLimit: row.messagingLimit,
                },
                accessTokenRotated: Boolean(body.accessToken),
                appSecretRotated: Boolean(body.appSecret),
                verifyTokenRotated: Boolean(newVerifyToken),
                ...(trialEnded ? { trialEnded } : {}),
              },
            },
            tx,
          );
          return row;
        })
        .catch(rethrowConflict);

      return c.json({
        connection: serializeConnection(updated),
        ...(newVerifyToken ? { verifyToken: newVerifyToken } : {}),
      });
    },
  )
  // Templates: any member reads them (the inbox picker); admins manage them.
  .get("/connections/:connectionId/templates", memberOnly, async (c) =>
    c.json({
      templates: await listTemplates(
        c.req.param("id") ?? "",
        c.req.param("connectionId"),
      ),
    }),
  )
  .post(
    "/connections/:connectionId/templates",
    adminOnly,
    validate("json", createTemplateSchema),
    async (c) =>
      c.json(
        {
          template: await createTemplate(
            templateActor(c),
            c.req.param("connectionId"),
            c.req.valid("json"),
          ),
        },
        201,
      ),
  )
  .patch(
    "/connections/:connectionId/templates/:templateId",
    adminOnly,
    validate("json", updateTemplateSchema),
    async (c) =>
      c.json({
        template: await updateTemplate(
          templateActor(c),
          c.req.param("connectionId"),
          c.req.param("templateId"),
          c.req.valid("json"),
        ),
      }),
  )
  .delete(
    "/connections/:connectionId/templates/:templateId",
    adminOnly,
    async (c) => {
      await deleteTemplate(
        templateActor(c),
        c.req.param("connectionId"),
        c.req.param("templateId"),
      );
      return c.json({ success: true });
    },
  )
  // Template campaigns to contact segments (issue #531): admins only.
  .get("/campaigns", adminOnly, async (c) =>
    c.json({ campaigns: await listCampaigns(c.req.param("id") ?? "") }),
  )
  .post(
    "/campaigns",
    adminOnly,
    validate("json", createCampaignSchema),
    async (c) =>
      c.json(
        {
          campaign: await createCampaign(templateActor(c), c.req.valid("json")),
        },
        201,
      ),
  )
  .get("/campaigns/:campaignId", adminOnly, async (c) =>
    c.json({
      campaign: await getCampaign(
        c.req.param("id") ?? "",
        c.req.param("campaignId"),
      ),
    }),
  )
  .post("/campaigns/:campaignId/cancel", adminOnly, async (c) =>
    c.json({
      campaign: await cancelCampaign(
        templateActor(c),
        c.req.param("campaignId"),
      ),
    }),
  )
  // Event templates (#532): admins map store and booking events.
  .get("/connections/:connectionId/event-templates", adminOnly, async (c) =>
    c.json({
      eventTemplates: await listEventTemplates(
        c.req.param("id") ?? "",
        c.req.param("connectionId"),
      ),
    }),
  )
  .put(
    "/connections/:connectionId/event-templates/:event",
    adminOnly,
    validate("json", upsertEventTemplateSchema),
    async (c) => {
      const eventTemplate = await upsertEventTemplate(
        templateActor(c),
        c.req.param("connectionId"),
        c.req.param("event"),
        c.req.valid("json"),
      );
      // An order event only arrives once the store sends its topic: made
      // sure of here, so a Shopify store connected before order events
      // existed (or whose subscription failed) starts sending, and the owner
      // is told when it cannot (`not_connected`, `failed`). A Salla store
      // sends them on its own (the app's webhooks); a Zid store's are
      // registered per store, as Shopify's (#633).
      const topics = shopifyTopicsOf(eventTemplate.event);
      const workspaceId = c.req.param("id") ?? "";
      // Each store platform on its own: a workspace can connect several.
      const storeEvents =
        topics.length > 0 && eventTemplate.enabled
          ? combineStoreEvents([
              await ensureShopifyOrderWebhooks(workspaceId, topics),
              (await isSallaConnected(workspaceId))
                ? "subscribed"
                : "not_connected",
              // Zid carts are not recovered yet (#535: Shopify and Salla).
              ...(eventTemplate.event === "cart_abandoned"
                ? []
                : [await ensureZidOrderWebhooks(workspaceId)]),
            ])
          : null;
      return c.json({ eventTemplate, storeEvents });
    },
  )
  .delete(
    "/connections/:connectionId/event-templates/:event",
    adminOnly,
    async (c) => {
      await deleteEventTemplate(
        templateActor(c),
        c.req.param("connectionId"),
        c.req.param("event"),
      );
      return c.json({ success: true });
    },
  )
  // The send log of event templates, newest first.
  .get("/event-sends", adminOnly, async (c) =>
    c.json({ sends: await listEventSends(c.req.param("id") ?? "") }),
  )
  // Abandoned-cart recovery (#535): the owner's delay, and per store the
  // carts reminded, recovered orders and their revenue.
  .get("/abandoned-carts", adminOnly, async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    return c.json({
      settings: await getAbandonedCartSettings(workspaceId),
      stores: await abandonedCartReport(workspaceId),
    });
  })
  .put(
    "/abandoned-carts/settings",
    adminOnly,
    validate("json", abandonedCartSettingsSchema),
    async (c) =>
      c.json({
        settings: await saveAbandonedCartSettings(
          templateActor(c),
          c.req.valid("json"),
        ),
      }),
  )
  // Sends that did not complete; replayed through the inbox retry endpoint.
  .get("/stuck-sends", adminOnly, async (c) =>
    c.json({
      sends: await listStuckWhatsAppSends(c.req.param("id") ?? ""),
    }),
  )
  .post(
    "/simulate",
    // Gate first: with the simulator off the route does not exist.
    async (c, next) => {
      if (!isSimulatorEnabled()) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
        });
      }
      await next();
    },
    adminOnly,
    validate("json", simulateSchema),
    async (c) => {
      const outcome = await checkAndConsumeRateLimits([
        {
          scope: "session",
          key: `whatsapp:simulate:user:${c.var.user.id}`,
          limit: SIMULATIONS_PER_USER_PER_MINUTE,
          windowMs: 60_000,
        },
      ]);
      if (!outcome.allowed && outcome.exceeded) {
        throwRateLimitExceeded(outcome.exceeded);
      }

      const body = c.req.valid("json");
      return c.json(
        await simulateInboundMessage({
          workspaceId: c.req.param("id") ?? "",
          ...body,
        }),
        200,
      );
    },
  );

/**
 * One status for the workspace's store platforms: `failed` when any
 * connected one failed, `subscribed` when one is connected, else
 * `not_connected`.
 */
export function combineStoreEvents(
  statuses: readonly StoreEventsStatus[],
): StoreEventsStatus {
  if (statuses.includes("failed")) return "failed";
  return statuses.includes("subscribed") ? "subscribed" : "not_connected";
}
