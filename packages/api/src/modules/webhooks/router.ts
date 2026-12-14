import { Hono } from "hono";
import * as z from "zod";

import { and, desc, eq } from "@workspace/db";
import { outboxEvent, webhookEndpoint } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { BRAND } from "@workspace/shared/constants";

import {
  enforceAuth,
  enforceOrganizationPermission,
  validate,
} from "../../middleware";
import { extractRequestAuditMeta } from "../audit/service";
import {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  findWebhookEndpoint,
} from "./endpoints";
import {
  enqueueWebhookEvent,
  resumeWebhookDeliveries,
  WEBHOOK_EVENT_TYPES,
} from "./outbox";

import type { WebhookEndpointActor } from "./endpoints";
import type { Permissions } from "@workspace/auth";
import type { Context, Next } from "hono";

const DELIVERY_LOG_LIMIT = 50;

const createEndpointSchema = z.object({
  url: z.string().trim().url().max(2048),
  description: z.string().trim().max(200).optional(),
  events: z
    .array(z.enum(WEBHOOK_EVENT_TYPES))
    .min(1)
    .max(WEBHOOK_EVENT_TYPES.length)
    .transform((events) => [...new Set(events)]),
});

const updateEndpointSchema = z.object({
  enabled: z.boolean(),
});

const can =
  (permissions: Permissions) =>
  (c: Context, next: Next): Promise<void | Response> =>
    enforceOrganizationPermission({
      organizationId: c.req.param("id"),
      permissions,
    })(c, next);

const serializeEndpoint = (row: typeof webhookEndpoint.$inferSelect) => ({
  id: row.id,
  url: row.url,
  description: row.description,
  events: row.events,
  enabled: row.enabled,
  createdAt: row.createdAt,
});

const findEndpoint = findWebhookEndpoint;

const userActor = (c: Context, userId: string): WebhookEndpointActor => ({
  type: "user",
  id: userId,
  userId,
  origin: "dashboard",
  auditMeta: extractRequestAuditMeta(c),
});

/**
 * Workspace webhook endpoints (issue #75), under
 * `/organizations/:id/webhooks`. Reading needs `apikey: read`; changes need
 * `apikey: create` / `revoke` (owners), like API keys.
 */
export const webhooksRouter = new Hono()
  .use(enforceAuth)
  .get("/", can({ apikey: ["read"] }), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const rows = await db
      .select()
      .from(webhookEndpoint)
      .where(eq(webhookEndpoint.workspaceId, workspaceId))
      .orderBy(desc(webhookEndpoint.createdAt));
    return c.json({
      endpoints: rows.map(serializeEndpoint),
      eventTypes: [...WEBHOOK_EVENT_TYPES],
    });
  })
  .post(
    "/",
    can({ apikey: ["create"] }),
    validate("json", createEndpointSchema),
    async (c) => {
      const body = c.req.valid("json");
      const { endpoint, secret } = await createWebhookEndpoint({
        workspaceId: c.req.param("id") ?? "",
        url: body.url,
        description: body.description,
        events: body.events,
        actor: userActor(c, c.var.user.id),
      });
      // The signing secret is returned once; only its ciphertext is kept.
      return c.json({ endpoint: serializeEndpoint(endpoint), secret }, 201);
    },
  )
  .patch(
    "/:endpointId",
    can({ apikey: ["create"] }),
    validate("json", updateEndpointSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const found = await findEndpoint(
        workspaceId,
        c.req.param("endpointId") ?? "",
      );
      const { enabled } = c.req.valid("json");
      const row = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(webhookEndpoint)
          .set({ enabled })
          .where(eq(webhookEndpoint.id, found.id))
          .returning();
        // Parked deliveries (and tests queued while disabled) go out now.
        if (enabled && !found.enabled) {
          await resumeWebhookDeliveries(tx, found.id);
        }
        return updated;
      });
      return c.json({ endpoint: serializeEndpoint(row ?? found) });
    },
  )
  .delete("/:endpointId", can({ apikey: ["revoke"] }), async (c) => {
    await deleteWebhookEndpoint({
      workspaceId: c.req.param("id") ?? "",
      endpointId: c.req.param("endpointId") ?? "",
      actor: userActor(c, c.var.user.id),
    });
    return c.json({ deleted: true });
  })
  .post("/:endpointId/test", can({ apikey: ["create"] }), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const found = await findEndpoint(
      workspaceId,
      c.req.param("endpointId") ?? "",
    );
    // Queued like any event: the worker signs, sends and logs it.
    const { eventId } = await enqueueWebhookEvent(db, {
      workspaceId,
      type: "webhook.test",
      endpointId: found.id,
      data: { message: `Test delivery from ${BRAND.name}` },
    });
    return c.json({ eventId }, 202);
  })
  .get("/:endpointId/deliveries", can({ apikey: ["read"] }), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const found = await findEndpoint(
      workspaceId,
      c.req.param("endpointId") ?? "",
    );
    const deliveries = await db
      .select({
        id: outboxEvent.id,
        eventId: outboxEvent.eventId,
        type: outboxEvent.type,
        status: outboxEvent.status,
        attempts: outboxEvent.attempts,
        lastStatusCode: outboxEvent.lastStatusCode,
        lastError: outboxEvent.lastError,
        lastAttemptAt: outboxEvent.lastAttemptAt,
        nextAttemptAt: outboxEvent.nextAttemptAt,
        deliveredAt: outboxEvent.deliveredAt,
        createdAt: outboxEvent.createdAt,
      })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.workspaceId, workspaceId),
          eq(outboxEvent.endpointId, found.id),
        ),
      )
      .orderBy(desc(outboxEvent.createdAt))
      .limit(DELIVERY_LOG_LIMIT);
    return c.json({ deliveries });
  });
