import { api } from "~/lib/api/client";

import type { InferResponseType } from "hono/client";

/** Mirrors `WEBHOOK_EVENT_TYPES` in `@workspace/api`. */
export const WEBHOOK_EVENTS = [
  "message.created",
  "conversation.created",
  "conversation.handed_off",
  "conversation.resolved",
  "lead.created",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const isWebhookEvent = (value: string): value is WebhookEvent =>
  WEBHOOK_EVENTS.some((event) => event === value);

export const EVENT_LABELS = {
  "message.created": "integrations.webhooks.events.message_created",
  "conversation.created": "integrations.webhooks.events.conversation_created",
  "conversation.handed_off":
    "integrations.webhooks.events.conversation_handed_off",
  "conversation.resolved": "integrations.webhooks.events.conversation_resolved",
  "lead.created": "integrations.webhooks.events.lead_created",
} as const satisfies Record<WebhookEvent, string>;

export const hooksRoute = () => api.organizations[":id"].webhooks;

export type EndpointRow = InferResponseType<
  ReturnType<typeof hooksRoute>["$get"],
  200
>["endpoints"][number];
export type DeliveryRow = InferResponseType<
  (typeof api.organizations)[":id"]["webhooks"][":endpointId"]["deliveries"]["$get"],
  200
>["deliveries"][number];

export const webhooksQueryKey = (organizationId: string) =>
  ["integrations", organizationId, "webhooks"] as const;
export const deliveriesQueryKey = (
  organizationId: string,
  endpointId: string,
) => ["integrations", organizationId, "deliveries", endpointId] as const;
