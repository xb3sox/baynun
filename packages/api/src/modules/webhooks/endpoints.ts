import { and, eq, sql } from "@workspace/db";
import { webhookEndpoint } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { generateId, HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import {
  assertWebhookUrlAllowed,
  encryptWebhookSecret,
  generateWebhookSecret,
  MAX_WEBHOOK_ENDPOINTS_PER_WORKSPACE,
} from "./outbox";

import type { WebhookEventType } from "./outbox";
import type { SelectWebhookEndpoint } from "@workspace/db/schema";

export interface WebhookEndpointActor {
  type: "user" | "system";
  /** User id, or `apikey:<id>` for the public API. */
  id: string;
  /** Set for dashboard users only (`created_by` references a user). */
  userId: string | null;
  /** Durable record of where an endpoint was added. */
  origin: "dashboard" | "api";
  auditMeta: { ipAddress: string | null; userAgent: string | null };
}

const hasSameEvents = (a: readonly string[], b: readonly string[]) =>
  new Set(a).size === new Set(b).size && a.every((event) => b.includes(event));

/**
 * Adds an endpoint: URL checks, a refusal of a settings endpoint that is
 * there already, the per-workspace limit, an encrypted
 * signing secret and an audit entry. The secret is returned once.
 */
export async function createWebhookEndpoint(input: {
  workspaceId: string;
  url: string;
  description?: string | null;
  events: WebhookEventType[];
  actor: WebhookEndpointActor;
}): Promise<{ endpoint: SelectWebhookEndpoint; secret: string }> {
  const { workspaceId, actor } = input;
  const url = assertWebhookUrlAllowed(input.url).toString();

  const id = generateId();
  const secret = generateWebhookSecret();
  const created = await db.transaction(async (tx) => {
    // One endpoint-adding request per workspace at a time, so parallel
    // requests (several Zaps turned on at once) cannot pass the limit.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`webhook-endpoints:${workspaceId}`}))`,
    );
    const existing = await tx
      .select({
        id: webhookEndpoint.id,
        url: webhookEndpoint.url,
        events: webhookEndpoint.events,
        origin: webhookEndpoint.origin,
      })
      .from(webhookEndpoint)
      .where(eq(webhookEndpoint.workspaceId, workspaceId));
    // Someone who lost the answer tries again: the first endpoint is there
    // already, and a second one would send every event twice.
    if (
      actor.origin === "dashboard" &&
      existing.some(
        (row) =>
          row.origin === "dashboard" &&
          row.url === url &&
          hasSameEvents(row.events, input.events),
      )
    ) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "webhooks.duplicate",
        message: "This address already gets these events",
      });
    }
    if (existing.length >= MAX_WEBHOOK_ENDPOINTS_PER_WORKSPACE) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "webhooks.limit_reached",
        message: `A workspace can have at most ${MAX_WEBHOOK_ENDPOINTS_PER_WORKSPACE} webhook endpoints`,
      });
    }
    const [row] = await tx
      .insert(webhookEndpoint)
      .values({
        id,
        workspaceId,
        url,
        description: input.description || null,
        events: input.events,
        encryptedSecret: encryptWebhookSecret(workspaceId, id, secret),
        createdBy: actor.userId,
        origin: actor.origin,
      })
      .returning();
    await recordAuditEvent(
      {
        workspaceId,
        actorType: actor.type,
        actorId: actor.id,
        action: "webhook_endpoint.created",
        resourceType: "webhook_endpoint",
        resourceId: id,
        ...actor.auditMeta,
        diff: { url, events: input.events },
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
  return { endpoint: created, secret };
}

export async function findWebhookEndpoint(
  workspaceId: string,
  endpointId: string,
): Promise<SelectWebhookEndpoint> {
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
 * Removes an endpoint of `workspaceId` (404 otherwise), audited. With
 * `onlyApiCreated`, endpoints a teammate added in settings (`origin`
 * `dashboard`, kept even when the creator is deleted) are treated as not
 * found: an API key only removes the hooks the API added.
 */
export async function deleteWebhookEndpoint(input: {
  workspaceId: string;
  endpointId: string;
  actor: WebhookEndpointActor;
  onlyApiCreated?: boolean;
}): Promise<void> {
  const found = await findWebhookEndpoint(input.workspaceId, input.endpointId);
  if (input.onlyApiCreated && found.origin !== "api") {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Webhook endpoint not found",
    });
  }
  await db.transaction(async (tx) => {
    await tx
      .delete(webhookEndpoint)
      .where(
        and(
          eq(webhookEndpoint.id, found.id),
          eq(webhookEndpoint.workspaceId, input.workspaceId),
        ),
      );
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: input.actor.type,
        actorId: input.actor.id,
        action: "webhook_endpoint.deleted",
        resourceType: "webhook_endpoint",
        resourceId: found.id,
        ...input.actor.auditMeta,
        diff: { url: found.url },
      },
      tx,
    );
  });
}
