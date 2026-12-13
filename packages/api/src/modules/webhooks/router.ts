import { Hono } from "hono";
import * as z from "zod";

import { and, desc, eq } from "@workspace/db";
import { outboxEvent, webhookEndpoint } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { generateId, HttpException } from "@workspace/shared/utils";

import {
  enforceAuth,
  enforceOrganizationPermission,
  validate,
} from "../../middleware";
import { extractRequestAuditMeta, recordAuditEvent } from "../audit/service";
import {
  assertWebhookUrlAllowed,
  encryptWebhookSecret,
  enqueueWebhookEvent,
  generateWebhookSecret,
  resumeWebhookDeliveries,
  WEBHOOK_EVENT_TYPES,
} from "./outbox";

import type { Permissions } from "@workspace/auth";
import type { Context, Next } from "hono";

const MAX_ENDPOINTS_PER_WORKSPACE = 10;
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

async function findEndpoint(workspaceId: string, endpointId: string) {
  const [row] = await db
    .select()
    .from(webhookEndpoint)
    .where(
      and(
        eq(webhookEndpoint.id, endpointId),
        eq(webhookEndpoint.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Webhook endpoint not found",
    });
  }
  return row;
}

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
      const workspaceId = c.req.param("id") ?? "";
      const body = c.req.valid("json");
      const url = assertWebhookUrlAllowed(body.url).toString();

      const existing = await db
        .select({ id: webhookEndpoint.id })
        .from(webhookEndpoint)
        .where(eq(webhookEndpoint.workspaceId, workspaceId));
      if (existing.length >= MAX_ENDPOINTS_PER_WORKSPACE) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "webhooks.limit_reached",
          message: `A workspace can have at most ${MAX_ENDPOINTS_PER_WORKSPACE} webhook endpoints`,
        });
      }

      const id = generateId();
      const secret = generateWebhookSecret();
      const created = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(webhookEndpoint)
          .values({
            id,
            workspaceId,
            url,
            description: body.description || null,
            events: body.events,
            encryptedSecret: encryptWebhookSecret(workspaceId, id, secret),
            createdBy: c.var.user.id,
          })
          .returning();
        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: c.var.user.id,
            action: "webhook_endpoint.created",
            resourceType: "webhook_endpoint",
            resourceId: id,
            ...extractRequestAuditMeta(c),
            diff: { url, events: body.events },
          },
          tx,
        );
        return row;
      });
      if (!created) {
        throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
          code: "webhooks.create_failed",
        });
      }

      // The signing secret is returned once; only its ciphertext is kept.
      return c.json({ endpoint: serializeEndpoint(created), secret }, 201);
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
    const workspaceId = c.req.param("id") ?? "";
    const found = await findEndpoint(
      workspaceId,
      c.req.param("endpointId") ?? "",
    );
    await db.transaction(async (tx) => {
      await tx.delete(webhookEndpoint).where(eq(webhookEndpoint.id, found.id));
      await recordAuditEvent(
        {
          workspaceId,
          actorType: "user",
          actorId: c.var.user.id,
          action: "webhook_endpoint.deleted",
          resourceType: "webhook_endpoint",
          resourceId: found.id,
          ...extractRequestAuditMeta(c),
          diff: { url: found.url },
        },
        tx,
      );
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
      data: { message: "Test delivery from Wasil" },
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
