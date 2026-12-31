import { Hono } from "hono";

import { and, eq } from "@workspace/db";
import {
  chatwootMapping,
  conversation,
  helpdeskConnection,
  helpdeskTicket,
  webhookDelivery,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../env";
import { localize } from "../../middleware";
import { onError } from "../../utils/on-error";
import { extractRequestAuditMeta, recordAuditEvent } from "../audit/service";
import { pushAgentReply, storeAgentReply } from "./agent-reply";
import {
  FRESHDESK_SECRET_HEADER,
  parseFreshdeskWebhook,
} from "./freshdesk-adapter";
import { HandoffTransitionError, transitionConversation } from "./handoff";
import { sha256Hex } from "./helpdesk-common";
import {
  createHelpdeskAdapter,
  decryptHelpdeskCredentials,
} from "./helpdesk-service";
import {
  HUBSPOT_SIGNATURE_HEADER,
  HUBSPOT_TIMESTAMP_HEADER,
  parseHubspotWebhook,
} from "./hubspot-adapter";
import {
  ZENDESK_SIGNATURE_HEADER,
  ZENDESK_TIMESTAMP_HEADER,
  parseZendeskWebhook,
} from "./zendesk-adapter";

import type {
  HelpdeskAdapterOptions,
  HelpdeskWebhookEvent,
} from "./helpdesk-common";
import type { SelectHelpdeskConnection } from "@workspace/db/schema";
import type { Context } from "hono";

const CONNECTION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_EVENTS_PER_DELIVERY = 100;

/** The path a helpdesk posts to; the dashboard shows it with the app URL. */
export function helpdeskWebhookPath(connectionId: string): string {
  return `/api/escalation/webhooks/helpdesk/${connectionId}`;
}

function notFound(): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: "Not found",
  });
}

function invalidSignature(): HttpException {
  return new HttpException(HttpStatusCode.UNAUTHORIZED, {
    code: "escalation.invalid_signature",
    message: "Invalid or expired helpdesk webhook signature",
  });
}

function invalidPayload(): HttpException {
  return new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
    code: "escalation.invalid_payload",
    message: "Invalid helpdesk webhook payload",
  });
}

/** The signature (or shared secret) and timestamp headers of a provider. */
function signatureHeaders(
  c: Context,
  provider: SelectHelpdeskConnection["provider"],
): { signature: string; timestamp?: string } {
  switch (provider) {
    case "zendesk":
      return {
        signature: c.req.header(ZENDESK_SIGNATURE_HEADER) ?? "",
        timestamp: c.req.header(ZENDESK_TIMESTAMP_HEADER),
      };
    case "hubspot":
      return {
        signature: c.req.header(HUBSPOT_SIGNATURE_HEADER) ?? "",
        timestamp: c.req.header(HUBSPOT_TIMESTAMP_HEADER),
      };
    case "freshdesk":
      return { signature: c.req.header(FRESHDESK_SECRET_HEADER) ?? "" };
  }
}

function parseEvents(
  row: SelectHelpdeskConnection,
  body: unknown,
  rawBody: string,
): HelpdeskWebhookEvent[] | null {
  switch (row.provider) {
    case "zendesk":
      return parseZendeskWebhook(body);
    case "hubspot":
      return parseHubspotWebhook(body, row.accountId);
    case "freshdesk":
      return parseFreshdeskWebhook(body, rawBody);
  }
}

type EventOutcome = "applied" | "deduplicated" | "unmapped";

/**
 * Applies one event to the conversation its ticket maps to, within the
 * connection's own workspace. The delivery id is recorded in the same
 * transaction, so a failed event is retried and a repeated one is a no-op.
 */
async function applyEvent(
  c: Context,
  row: SelectHelpdeskConnection,
  event: HelpdeskWebhookEvent,
): Promise<EventOutcome> {
  const [ticket] = await db
    .select({ conversationId: helpdeskTicket.conversationId })
    .from(helpdeskTicket)
    .where(
      and(
        eq(helpdeskTicket.connectionId, row.id),
        eq(helpdeskTicket.workspaceId, row.workspaceId),
        eq(helpdeskTicket.externalTicketId, event.ticketId),
      ),
    )
    .limit(1);
  if (!ticket) return "unmapped";

  // Handed to Chatwoot since this ticket was opened: Chatwoot owns it now.
  const [chatwoot] = await db
    .select({ id: chatwootMapping.id })
    .from(chatwootMapping)
    .where(
      and(
        eq(chatwootMapping.workspaceId, row.workspaceId),
        eq(chatwootMapping.conversationId, ticket.conversationId),
      ),
    )
    .limit(1);
  if (chatwoot) return "unmapped";

  const outcome = await db.transaction(async (tx): Promise<EventOutcome> => {
    const [delivery] = await tx
      .insert(webhookDelivery)
      .values({
        workspaceId: row.workspaceId,
        provider: row.provider,
        deliveryId: `${row.id}:${event.deliveryId}`,
        status: "processed",
        payloadHash: sha256Hex(JSON.stringify(event)),
      })
      .onConflictDoNothing({
        target: [
          webhookDelivery.workspaceId,
          webhookDelivery.provider,
          webhookDelivery.deliveryId,
        ],
      })
      .returning({ id: webhookDelivery.id });
    if (!delivery) return "deduplicated";

    // Lock order shared with the handoff state machine: the conversation
    // row first, then the audit chain (see the Chatwoot webhook).
    const [locked] = await tx
      .select({ id: conversation.id, channel: conversation.channel })
      .from(conversation)
      .where(
        and(
          eq(conversation.id, ticket.conversationId),
          eq(conversation.workspaceId, row.workspaceId),
        ),
      )
      .for("update");
    if (!locked) return "unmapped";

    await recordAuditEvent(
      {
        workspaceId: row.workspaceId,
        actorType: "webhook",
        action: "escalation.helpdesk_webhook_received",
        resourceType: "webhook_delivery",
        resourceId: delivery.id,
        ...extractRequestAuditMeta(c),
        diff: {
          provider: row.provider,
          deliveryId: event.deliveryId,
          event: event.type,
          conversationId: ticket.conversationId,
        },
      },
      tx,
    );

    if (event.type === "agent_reply") {
      await storeAgentReply(tx, {
        workspaceId: row.workspaceId,
        conversation: locked,
        content: event.body,
      });
      return "applied";
    }

    try {
      await transitionConversation(
        {
          workspaceId: row.workspaceId,
          conversationId: ticket.conversationId,
          event: event.type === "resolved" ? "resume_ai" : "external_escalate",
          // A helpdesk may only hand back what it owns, never a built-in
          // waiting / human_handling session.
          onlyFrom: event.type === "resolved" ? ["escalated"] : undefined,
          actor: { type: "webhook" },
          reason: `${row.provider}:${event.type}`,
        },
        tx,
      );
    } catch (error) {
      // Already there (repeat delivery) or not a legal move from here.
      if (!(error instanceof HandoffTransitionError)) throw error;
    }
    return "applied";
  });

  if (outcome === "applied" && event.type === "agent_reply") {
    await pushAgentReply({
      workspaceId: row.workspaceId,
      conversationId: ticket.conversationId,
    });
  }
  return outcome;
}

/**
 * Public webhook for workspace helpdesks: `POST /:connectionId`. The id only
 * selects the connection; the delivery is accepted only with the vendor's
 * signature (Zendesk, HubSpot) or the shared secret header (Freshdesk) made
 * with that connection's own secret.
 */
export function createHelpdeskWebhookRouter(
  options: HelpdeskAdapterOptions = {},
) {
  return new Hono()
    .use(localize)
    .onError(onError)
    .post("/:connectionId", async (c) => {
      const connectionId = c.req.param("connectionId");
      if (!CONNECTION_ID.test(connectionId)) throw notFound();
      const [row] = await db
        .select()
        .from(helpdeskConnection)
        .where(eq(helpdeskConnection.id, connectionId))
        .limit(1);
      if (!row) throw notFound();
      if (!row.enabled) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "escalation.helpdesk_disabled",
          message: "This helpdesk connection is disabled",
        });
      }

      const rawBody = await c.req.text();
      const publicUrl = (env.URL ?? "").replace(/\/+$/, "");
      const requestUrl = c.req.url.split("#")[0] ?? c.req.url;
      const adapter = createHelpdeskAdapter(
        row,
        decryptHelpdeskCredentials(row),
        {
          ...options,
          webhookUrls: [
            ...(publicUrl
              ? [`${publicUrl}${helpdeskWebhookPath(row.id)}`]
              : []),
            requestUrl,
          ],
        },
      );
      const { signature, timestamp } = signatureHeaders(c, row.provider);
      if (!adapter.verifyWebhookSignature(signature, rawBody, timestamp)) {
        throw invalidSignature();
      }

      let body: unknown;
      try {
        body = JSON.parse(rawBody);
      } catch {
        throw invalidPayload();
      }
      const events = parseEvents(row, body, rawBody);
      if (!events || events.length > MAX_EVENTS_PER_DELIVERY) {
        throw invalidPayload();
      }

      const outcomes: EventOutcome[] = [];
      for (const event of events) {
        outcomes.push(await applyEvent(c, row, event));
      }
      const count = (outcome: EventOutcome) =>
        outcomes.filter((o) => o === outcome).length;

      logger.info(
        {
          action: "escalation.helpdesk_webhook_received",
          workspaceId: row.workspaceId,
          provider: row.provider,
          events: events.length,
        },
        "Helpdesk webhook recorded",
      );

      return c.json(
        {
          accepted: true,
          applied: count("applied"),
          deduplicated: count("deduplicated"),
          ignored: count("unmapped"),
        },
        200,
      );
    });
}

export const helpdeskWebhookRouter = createHelpdeskWebhookRouter();
