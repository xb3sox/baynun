import * as z from "zod";

import { logger } from "@workspace/shared/logger";

import {
  assertWorkspaceId,
  escalationHandoffInputSchema,
} from "../core/contracts";
import {
  buildHandoffTranscript,
  customerNote,
  fileBlob,
  helpdeskErrorStatus,
  helpdeskRequest,
  htmlToText,
  safeEqual,
  scopedVisitorId,
  sha256Hex,
  textToHtml,
  ticketSubject,
  uploadAttachments,
} from "./helpdesk-common";

import type {
  EscalationAttachment,
  IEscalationProvider,
} from "../core/contracts";
import type { FileAttachment } from "./helpdesk-common";
import type {
  HelpdeskAdapterOptions,
  HelpdeskWebhookEvent,
} from "./helpdesk-common";

export interface FreshdeskConfig {
  /** `acme` for acme.freshdesk.com. */
  domain: string;
  apiKey: string;
  /**
   * Freshdesk automation webhooks are not signed: the rule sends this shared
   * secret in the `X-Baynun-Webhook-Secret` header instead.
   */
  webhookSecret?: string;
}

export const FRESHDESK_SECRET_HEADER = "x-baynun-webhook-secret";

const VENDOR = "Freshdesk";
// Freshdesk enums: status 2 = Open, priority 1 = Low, source 7 = Chat.
const STATUS_OPEN = 2;
const PRIORITY_LOW = 1;
const SOURCE_CHAT = 7;
const idSchema = z.union([z.string(), z.number()]).transform(String);
const objectSchema = z.object({ id: idSchema });

function freshdeskAuthHeaders(config: Pick<FreshdeskConfig, "apiKey">) {
  return {
    authorization: `Basic ${Buffer.from(`${config.apiKey}:X`).toString("base64")}`,
  };
}

/** Checks the API key with one authenticated read (`/agents/me`). */
export async function verifyFreshdeskCredentials(
  config: Pick<FreshdeskConfig, "domain" | "apiKey">,
  options: HelpdeskAdapterOptions = {},
): Promise<void> {
  await helpdeskRequest(
    {
      fetchFn: options.fetchImpl ?? fetch,
      vendor: VENDOR,
      action: "verify credentials",
      url: `https://${config.domain}.freshdesk.com/api/v2/agents/me`,
      method: "GET",
      headers: freshdeskAuthHeaders(config),
    },
    objectSchema,
  );
}

/** The attachments whose bytes are at hand (sent as files). */
function withFiles(
  attachments?: readonly EscalationAttachment[],
): ReadonlySet<EscalationAttachment> {
  return new Set(
    (attachments ?? []).filter((att) => Buffer.isBuffer(att.buffer)),
  );
}

/**
 * Freshdesk handoff: a ticket from the visitor (by email, else by a
 * workspace-scoped unique external id) whose description is the transcript.
 * Follow-up visitor messages are private notes; agent replies and resolved
 * tickets come back through an automation-rule webhook. Freshdesk takes
 * files only on a ticket or note (multipart, at most 20 MB in all), so each
 * visitor file of the handoff is its own private note.
 */
export function createFreshdeskEscalationAdapter(
  config: FreshdeskConfig,
  options: HelpdeskAdapterOptions = {},
): IEscalationProvider {
  const fetchFn = options.fetchImpl ?? fetch;
  const baseUrl = `https://${config.domain}.freshdesk.com/api/v2`;
  const headers = freshdeskAuthHeaders(config);
  const post = (action: string, path: string, body: unknown) =>
    helpdeskRequest(
      {
        fetchFn,
        vendor: VENDOR,
        action,
        url: `${baseUrl}${path}`,
        method: "POST",
        headers,
        body,
      },
      objectSchema,
    );
  /** A private note carrying files (multipart). */
  const postFileNote = (
    ticketId: string,
    html: string,
    files: readonly FileAttachment[],
  ) => {
    const form = new FormData();
    form.append("body", html);
    form.append("private", "true");
    for (const att of files) {
      form.append("attachments[]", fileBlob(att), att.filename);
    }
    return helpdeskRequest(
      {
        fetchFn,
        vendor: VENDOR,
        action: "add note",
        url: `${baseUrl}/tickets/${encodeURIComponent(ticketId)}/notes`,
        method: "POST",
        headers,
        form,
      },
      objectSchema,
    );
  };

  return {
    kind: "helpdesk",
    checkAvailability: async (workspaceId) => {
      assertWorkspaceId(workspaceId);
      return { available: false, onlineAgents: 0 };
    },

    async createHandoff(input) {
      const parsed = escalationHandoffInputSchema.parse(input);
      assertWorkspaceId(parsed.workspaceId);
      const name =
        parsed.customer.name?.trim() ||
        parsed.customer.email ||
        "Website visitor";
      const requester = parsed.customer.email
        ? { email: parsed.customer.email, name }
        : { unique_external_id: scopedVisitorId(parsed), name };

      const ticket = await post("create ticket", "/tickets", {
        subject: ticketSubject(parsed),
        description: textToHtml(
          buildHandoffTranscript(parsed, withFiles(parsed.attachments)),
        ),
        status: STATUS_OPEN,
        priority: PRIORITY_LOW,
        source: SOURCE_CHAT,
        tags: ["baynun_handoff"],
        ...requester,
      });
      // The ticket exists already: a file Freshdesk refuses is logged, not
      // a failed handoff.
      await uploadAttachments(VENDOR, parsed.attachments, (att) =>
        postFileNote(
          ticket.id,
          textToHtml(`File the customer shared in the chat: ${att.filename}`),
          [att],
        ),
      );

      return {
        externalConversationId: ticket.id,
        inboxId: "freshdesk",
        status: "queued",
        onlineAgents: 0,
        available: false,
      };
    },

    async sendMessage(workspaceId, ticketId, message, attachments) {
      assertWorkspaceId(workspaceId);
      const attached = withFiles(attachments);
      if (attached.size > 0) {
        try {
          await postFileNote(
            ticketId,
            textToHtml(customerNote(message, attachments, attached)),
            (attachments ?? []).filter((att): att is FileAttachment =>
              attached.has(att),
            ),
          );
          return;
        } catch (error) {
          // Files refused: the message still goes, with links instead.
          logger.warn(
            { vendor: VENDOR, status: helpdeskErrorStatus(error) ?? null },
            "Freshdesk refused the note's files; sending links instead",
          );
        }
      }
      await post("add note", `/tickets/${encodeURIComponent(ticketId)}/notes`, {
        body: textToHtml(customerNote(message, attachments)),
        private: true,
      });
    },

    // A shared secret, not a signature: compared in constant time.
    verifyWebhookSignature(signature) {
      if (!config.webhookSecret || !signature) return false;
      return safeEqual(config.webhookSecret, signature.trim());
    },
  };
}

const freshdeskPayloadSchema = z.object({
  event: z.enum(["reply", "status"]),
  ticket_id: idSchema,
  /** `{{ticket.modified_on}}`: tells two updates with the same text apart. */
  modified_on: z.string().trim().min(1),
  body: z.string().optional(),
  status: z.union([z.string(), z.number()]).transform(String).optional(),
});

const RESOLVED_STATUSES = new Set(["resolved", "closed", "4", "5"]);

/**
 * The JSON bodies the setup guide asks for in two Freshdesk automation
 * rules (Freshdesk wraps nothing, but a `freshdesk_webhook` key is accepted):
 * - `{"event":"reply","ticket_id":"{{ticket.id}}","modified_on":"{{ticket.modified_on}}","body":"{{ticket.latest_public_comment}}"}`
 * - `{"event":"status","ticket_id":"{{ticket.id}}","modified_on":"{{ticket.modified_on}}","status":"{{ticket.status}}"}`
 * Freshdesk sends no delivery id: the raw body's hash deduplicates its
 * retries (the same rendered body), and `modified_on`, required, keeps a
 * repeated reply text or a second resolve from looking like a retry.
 */
export function parseFreshdeskWebhook(
  body: unknown,
  rawBody: string,
): HelpdeskWebhookEvent[] | null {
  const unwrapped =
    body && typeof body === "object" && "freshdesk_webhook" in body
      ? (body as { freshdesk_webhook: unknown }).freshdesk_webhook
      : body;
  const parsed = freshdeskPayloadSchema.safeParse(unwrapped);
  if (!parsed.success) return null;
  const data = parsed.data;
  const base = {
    deliveryId: `${data.ticket_id}:${sha256Hex(rawBody)}`,
    ticketId: data.ticket_id,
  };
  if (data.event === "reply") {
    const text = htmlToText(data.body ?? "");
    return text ? [{ ...base, type: "agent_reply", body: text }] : [];
  }
  return RESOLVED_STATUSES.has((data.status ?? "").trim().toLowerCase())
    ? [{ ...base, type: "resolved" }]
    : [];
}
