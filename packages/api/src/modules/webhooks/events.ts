import type { SubscribableWebhookEventType } from "./outbox";

/** `data` of a `lead.created` event. Same shape from every capture path. */
export interface LeadCreatedEventData {
  leadId: string;
  agentId: string;
  conversationId: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
  interest: string | null;
  source: string | null;
}

export function leadCreatedEventData(row: {
  id: string;
  agentId: string;
  conversationId: string | null;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  company?: string | null;
  interest?: string | null;
  source?: string | null;
}): LeadCreatedEventData {
  return {
    leadId: row.id,
    agentId: row.agentId,
    conversationId: row.conversationId,
    name: row.name ?? null,
    email: row.email ?? null,
    phone: row.phone ?? null,
    company: row.company ?? null,
    interest: row.interest ?? null,
    source: row.source ?? null,
  };
}

const SAMPLE_WORKSPACE_ID = "ws_sample";
const SAMPLE_CREATED_AT = "2026-01-01T09:00:00.000Z";

const SAMPLE_DATA: Record<
  SubscribableWebhookEventType,
  Record<string, unknown>
> = {
  "message.created": {
    agentId: "agt_sample",
    conversationId: "conv_sample",
    messageId: "msg_sample",
    channel: "api",
    text: "We open at 9 in the morning.",
  },
  "conversation.created": {
    conversationId: "conv_sample",
    agentId: "agt_sample",
    channel: "widget",
  },
  "conversation.handed_off": {
    conversationId: "conv_sample",
    agentId: "agt_sample",
    channel: "whatsapp",
    from: "active",
    to: "waiting",
    reason: "The visitor asked for a person",
  },
  "conversation.resolved": {
    conversationId: "conv_sample",
    agentId: "agt_sample",
    channel: "widget",
    from: "human_handling",
    to: "closed",
    reason: null,
  },
  "lead.created": {
    ...leadCreatedEventData({
      id: "lead_sample",
      agentId: "agt_sample",
      conversationId: "conv_sample",
      name: "Sara Ahmed",
      email: "sara@example.com",
      phone: "+966500000000",
      company: null,
      interest: "Pricing",
      source: "widget",
    }),
  },
};

/**
 * A fixed example of an event, in the exact envelope the worker delivers.
 * Zapier and similar tools show it while a customer maps fields, before any
 * real event exists.
 */
export function sampleWebhookEvent(type: SubscribableWebhookEventType): {
  id: string;
  type: SubscribableWebhookEventType;
  createdAt: string;
  workspaceId: string;
  data: Record<string, unknown>;
} {
  return {
    id: `evt_sample_${type.replace(".", "_")}`,
    type,
    createdAt: SAMPLE_CREATED_AT,
    workspaceId: SAMPLE_WORKSPACE_ID,
    data: SAMPLE_DATA[type],
  };
}
