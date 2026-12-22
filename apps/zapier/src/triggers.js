/** @import { Action, Bundle, Z } from "./types" */
import { createHmac, timingSafeEqual } from "node:crypto";

import { apiUrl, flattenEvent } from "./client.js";

/** Baynun signs every delivery (`packages/api/src/modules/webhooks/outbox.ts`). */
const SIGNATURE_HEADER = "x-baynun-signature";

/** A signature older (or newer) than this is a replay: dropped. */
export const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

/**
 * How long a delivered event id is remembered: the whole window in which its
 * signature is accepted (either side of the signing time), so a replay or a
 * retry of the same event never triggers the Zap twice.
 */
export const DELIVERY_DEDUPE_TTL_SECONDS = 2 * SIGNATURE_TOLERANCE_SECONDS;

/**
 * The events this hook has not seen yet, remembering each one. Keyed by hook
 * and event id, so every Zap subscribed to an event still gets it once.
 * @param {Z} z
 * @param {Bundle} bundle
 * @param {Record<string, unknown>[]} items
 * @returns {Promise<Record<string, unknown>[]>}
 */
async function firstDeliveries(z, bundle, items) {
  const hookId = bundle.subscribeData?.id ?? "";
  const fresh = [];
  for (const item of items) {
    const key = `baynun:delivery:${hookId}:${String(item.id)}`;
    if (await z.cache.get(key)) continue;
    await z.cache.set(key, true, DELIVERY_DEDUPE_TTL_SECONDS);
    fresh.push(item);
  }
  return fresh;
}

/**
 * The `X-Baynun-Signature` header of a hook request, whichever way Zapier
 * names it (`Http-X-Baynun-Signature` in `rawRequest`).
 * @param {Record<string, string> | undefined} headers
 * @returns {string | undefined}
 */
function signatureHeader(headers) {
  for (const [name, value] of Object.entries(headers ?? {})) {
    const bare = name.toLowerCase().replace(/^http-/, "");
    if (bare === SIGNATURE_HEADER) return value;
  }
  return undefined;
}

/**
 * Checks `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">` with the
 * hook's secret, in constant time, and refuses stale timestamps.
 * @param {string} secret
 * @param {string} body
 * @param {string} header
 * @param {number} nowSeconds
 * @returns {boolean}
 */
export function isValidBaynunSignature(secret, body, header, nowSeconds) {
  const parts = new Map(
    header.split(",").map((part) => {
      const [key, ...rest] = part.split("=");
      return [key?.trim() ?? "", rest.join("=")];
    }),
  );
  const timestamp = Number(parts.get("t"));
  const given = parts.get("v1") ?? "";
  if (!Number.isInteger(timestamp) || !/^[0-9a-f]{64}$/.test(given)) {
    return false;
  }
  if (Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_SECONDS) {
    return false;
  }
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
  return timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

/**
 * The delivered event, once its signature checks out. A hook subscribed by
 * this app always has the secret Baynun returned on subscribe, so an
 * unsigned, mis-signed or stale request is dropped (no trigger): anyone who
 * learns the Zap's catch URL cannot inject events. The signed raw body is
 * the one used. A hook without a secret cannot prove a delivery is Baynun's,
 * so its requests are dropped too.
 * @param {Bundle} bundle
 * @returns {unknown[]}
 */
function verifiedEvents(bundle) {
  const secret = bundle.subscribeData?.secret;
  if (!secret) return [];
  const header = signatureHeader(bundle.rawRequest?.headers);
  const body = bundle.rawRequest?.content;
  if (!header || typeof body !== "string") return [];
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!isValidBaynunSignature(secret, body, header, nowSeconds)) return [];
  return [JSON.parse(body)];
}

/**
 * Instant (REST hook) trigger for one Baynun event type. Turning a Zap on
 * subscribes its URL (`POST /api/v1/hooks`); turning it off unsubscribes
 * (`DELETE /api/v1/hooks/:id`). Baynun then POSTs each event as it happens.
 * @param {{ key: string; event: string; noun: string; label: string; description: string; sample: Record<string, unknown> }} spec
 * @returns {Action}
 */
function hookTrigger(spec) {
  return {
    key: spec.key,
    noun: spec.noun,
    display: { label: spec.label, description: spec.description },
    operation: {
      type: "hook",
      /**
       * @param {Z} z
       * @param {Bundle} bundle
       */
      performSubscribe: async (z, bundle) => {
        if (!bundle.targetUrl) throw new Error("Zapier sent no target URL");
        const response = await z.request({
          url: apiUrl("/hooks"),
          method: "POST",
          body: {
            url: bundle.targetUrl,
            events: [spec.event],
            description: `Zapier: ${spec.label}`,
          },
        });
        return response.data;
      },
      /**
       * @param {Z} z
       * @param {Bundle} bundle
       */
      performUnsubscribe: async (z, bundle) => {
        const id = bundle.subscribeData?.id;
        if (!id) return { deleted: false };
        const response = await z.request({
          url: apiUrl(`/hooks/${encodeURIComponent(id)}`),
          method: "DELETE",
          skipThrowForStatus: true,
        });
        // Already removed in Baynun (e.g. deleted in settings): the Zap can
        // still be turned off.
        if (response.status === 404) return { deleted: false };
        if (response.status >= 400) {
          throw new Error(`Baynun refused to unsubscribe (${response.status})`);
        }
        return response.data;
      },
      /**
       * @param {Z} z
       * @param {Bundle} bundle
       */
      perform: async (z, bundle) =>
        firstDeliveries(z, bundle, verifiedEvents(bundle).map(flattenEvent)),
      /**
       * A sample while the Zap is built (no real event exists yet).
       * @param {Z} z
       * @param {Bundle} _bundle
       */
      performList: async (z, _bundle) => {
        const response = await z.request({
          url: apiUrl("/hooks/sample"),
          method: "GET",
          params: { event: spec.event },
        });
        const events = Array.isArray(response.data) ? response.data : [];
        return events.map(flattenEvent);
      },
      sample: spec.sample,
    },
  };
}

const conversationSample = {
  id: "evt_sample_conversation",
  event: "conversation.created",
  createdAt: "2026-01-01T09:00:00.000Z",
  workspaceId: "ws_sample",
  conversationId: "conv_sample",
  agentId: "agt_sample",
  channel: "widget",
};

export const newConversation = hookTrigger({
  key: "new_conversation",
  event: "conversation.created",
  noun: "Conversation",
  label: "New Conversation",
  description: "Triggers when a visitor starts a new conversation.",
  sample: conversationSample,
});

export const newLead = hookTrigger({
  key: "new_lead",
  event: "lead.created",
  noun: "Lead",
  label: "New Lead",
  description: "Triggers when an agent captures a new lead.",
  sample: {
    id: "evt_sample_lead",
    event: "lead.created",
    createdAt: "2026-01-01T09:00:00.000Z",
    workspaceId: "ws_sample",
    leadId: "lead_sample",
    agentId: "agt_sample",
    conversationId: "conv_sample",
    name: "Sara Ahmed",
    email: "sara@example.com",
    phone: "+966500000000",
    company: null,
    interest: "Pricing",
    source: "widget",
  },
});

export const conversationHandedOff = hookTrigger({
  key: "conversation_handed_off",
  event: "conversation.handed_off",
  noun: "Conversation",
  label: "Conversation Handed Off",
  description:
    "Triggers when a conversation is handed from the AI to your team.",
  sample: {
    ...conversationSample,
    id: "evt_sample_handed_off",
    event: "conversation.handed_off",
    from: "active",
    to: "waiting",
    reason: "The visitor asked for a person",
  },
});

export const conversationResolved = hookTrigger({
  key: "conversation_resolved",
  event: "conversation.resolved",
  noun: "Conversation",
  label: "Conversation Resolved",
  description: "Triggers when a conversation is marked resolved.",
  sample: {
    ...conversationSample,
    id: "evt_sample_resolved",
    event: "conversation.resolved",
    from: "human_handling",
    to: "closed",
    reason: null,
  },
});

/**
 * Hidden polling trigger that fills the "Agent" dropdown of the actions.
 * @type {Action}
 */
export const agentList = {
  key: "agent_list",
  noun: "Agent",
  display: {
    label: "List Agents",
    description: "Lists the workspace's agents for dropdowns.",
    hidden: true,
  },
  operation: {
    /**
     * @param {Z} z
     * @param {Bundle} _bundle
     */
    perform: async (z, _bundle) => {
      const response = await z.request({
        url: apiUrl("/agents"),
        method: "GET",
      });
      const data = /** @type {{ agents?: unknown[] }} */ (response.data);
      return data.agents ?? [];
    },
    sample: { id: "agt_sample", name: "Support agent", status: "active" },
  },
};
