import * as z from "zod";

import {
  assertWorkspaceId,
  escalationHandoffInputSchema,
} from "../core/contracts";
import {
  buildHandoffTranscript,
  customerNote,
  fileBlob,
  helpdeskHttpError,
  helpdeskRequest,
  hmacBase64,
  isFreshTimestamp,
  safeEqual,
  scopedVisitorId,
  ticketSubject,
  uploadAttachments,
} from "./helpdesk-common";

import type {
  EscalationAttachment,
  EscalationHandoffInput,
  IEscalationProvider,
} from "../core/contracts";
import type {
  HelpdeskAdapterOptions,
  HelpdeskWebhookEvent,
} from "./helpdesk-common";

export interface ZendeskConfig {
  /** `acme` for acme.zendesk.com. */
  subdomain: string;
  /** The agent the API token belongs to. */
  email: string;
  apiToken: string;
  /** The webhook's signing secret (Admin Center > Webhooks). */
  webhookSecret?: string;
}

export const ZENDESK_SIGNATURE_HEADER = "x-zendesk-webhook-signature";
export const ZENDESK_TIMESTAMP_HEADER = "x-zendesk-webhook-signature-timestamp";

const VENDOR = "Zendesk";
const idSchema = z.union([z.string(), z.number()]).transform(String);
const userResponseSchema = z.object({ user: z.object({ id: idSchema }) });
const userSearchSchema = z.object({
  users: z.array(z.object({ id: idSchema })),
});
const ticketResponseSchema = z.object({ ticket: z.object({ id: idSchema }) });
const meResponseSchema = z.object({
  user: z.object({ id: idSchema.nullable().optional() }),
});

function zendeskAuthHeaders(config: ZendeskConfig): Record<string, string> {
  return {
    authorization: `Basic ${Buffer.from(`${config.email}/token:${config.apiToken}`).toString("base64")}`,
  };
}

/**
 * Checks the API token with one authenticated read (`/users/me`). Zendesk
 * answers bad credentials with 401, or with the anonymous user (no id):
 * both throw a 401 error.
 */
export async function verifyZendeskCredentials(
  config: Pick<ZendeskConfig, "subdomain" | "email" | "apiToken">,
  options: HelpdeskAdapterOptions = {},
): Promise<void> {
  const me = await helpdeskRequest(
    {
      fetchFn: options.fetchImpl ?? fetch,
      vendor: VENDOR,
      action: "verify credentials",
      url: `https://${config.subdomain}.zendesk.com/api/v2/users/me.json`,
      method: "GET",
      headers: zendeskAuthHeaders(config),
    },
    meResponseSchema,
  );
  if (me.user.id == null) {
    throw helpdeskHttpError(VENDOR, "verify credentials", 401);
  }
}
const anyResponseSchema = z.unknown();
const uploadResponseSchema = z.object({
  upload: z.object({ token: z.string().min(1) }),
});

/**
 * Zendesk handoff: the visitor becomes the ticket's requester (matched by
 * email, else by a workspace-scoped external id) and the transcript is the
 * ticket's first comment, internal so the customer is not emailed it.
 * Follow-up visitor messages are internal notes; public agent replies and
 * status changes come back through the signed webhook.
 */
export function createZendeskEscalationAdapter(
  config: ZendeskConfig,
  options: HelpdeskAdapterOptions = {},
): IEscalationProvider {
  const fetchFn = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const baseUrl = `https://${config.subdomain}.zendesk.com/api/v2`;
  const headers = zendeskAuthHeaders(config);
  const call = <T>(
    action: string,
    path: string,
    method: "GET" | "POST" | "PUT",
    schema: z.ZodType<T>,
    body?: unknown,
  ) =>
    helpdeskRequest(
      {
        fetchFn,
        vendor: VENDOR,
        action,
        url: `${baseUrl}${path}`,
        method,
        headers,
        body,
      },
      schema,
    );

  /** An existing end user with this external id, else a new one. */
  const findOrCreateVisitor = async (
    input: EscalationHandoffInput,
  ): Promise<string> => {
    const externalId = scopedVisitorId(input);
    const found = await call(
      "find requester",
      `/users/search.json?external_id=${encodeURIComponent(externalId)}`,
      "GET",
      userSearchSchema,
    );
    const existing = found.users[0];
    if (existing) return existing.id;
    const created = await call(
      "create requester",
      "/users.json",
      "POST",
      userResponseSchema,
      {
        user: {
          name: input.customer.name?.trim() || "Website visitor",
          external_id: externalId,
        },
      },
    );
    return created.user.id;
  };

  /** Each visitor file as a Zendesk upload, for a comment's `uploads`. */
  const uploadFiles = (attachments?: readonly EscalationAttachment[]) =>
    uploadAttachments(VENDOR, attachments, async (att) => {
      const res = await helpdeskRequest(
        {
          fetchFn,
          vendor: VENDOR,
          action: "upload attachment",
          url: `${baseUrl}/uploads.json?filename=${encodeURIComponent(att.filename)}`,
          method: "POST",
          headers,
          file: fileBlob(att),
        },
        uploadResponseSchema,
      );
      return res.upload.token;
    });

  return {
    kind: "helpdesk",
    // A ticket queue, not live chat: the handoff is always queued.
    checkAvailability: async (workspaceId) => {
      assertWorkspaceId(workspaceId);
      return { available: false, onlineAgents: 0 };
    },

    async createHandoff(input) {
      const parsed = escalationHandoffInputSchema.parse(input);
      assertWorkspaceId(parsed.workspaceId);

      // With an email Zendesk matches or creates the user itself and never
      // edits an existing one (a visitor cannot rename a customer).
      const requester = parsed.customer.email
        ? {
            requester: {
              email: parsed.customer.email,
              name: parsed.customer.name?.trim() || parsed.customer.email,
            },
          }
        : { requester_id: Number(await findOrCreateVisitor(parsed)) };
      const files = await uploadFiles(parsed.attachments);

      const created = await call(
        "create ticket",
        "/tickets.json",
        "POST",
        ticketResponseSchema,
        {
          ticket: {
            subject: ticketSubject(parsed),
            comment: {
              body: buildHandoffTranscript(parsed, files.attached),
              public: false,
              ...(files.uploaded.length > 0 ? { uploads: files.uploaded } : {}),
            },
            external_id: parsed.conversationId,
            tags: ["baynun_handoff"],
            ...requester,
          },
        },
      );

      return {
        externalConversationId: created.ticket.id,
        inboxId: "zendesk",
        status: "queued",
        onlineAgents: 0,
        available: false,
      };
    },

    async sendMessage(workspaceId, ticketId, message, attachments) {
      assertWorkspaceId(workspaceId);
      const files = await uploadFiles(attachments);
      await call(
        "add note",
        `/tickets/${encodeURIComponent(ticketId)}.json`,
        "PUT",
        anyResponseSchema,
        {
          ticket: {
            comment: {
              body: customerNote(message, attachments, files.attached),
              public: false,
              ...(files.uploaded.length > 0 ? { uploads: files.uploaded } : {}),
            },
          },
        },
      );
    },

    /**
     * Zendesk signs `timestamp + raw body` with the webhook's signing secret
     * (HMAC-SHA256, base64). The timestamp is ISO 8601; stale ones are
     * refused, and deliveries are deduplicated by event id.
     */
    verifyWebhookSignature(signature, payload, timestampHeader) {
      if (!config.webhookSecret || !signature || !timestampHeader) return false;
      const timestamp = timestampHeader.trim();
      if (!isFreshTimestamp(Date.parse(timestamp), now())) return false;
      return safeEqual(
        hmacBase64(config.webhookSecret, `${timestamp}${payload}`),
        signature.trim(),
      );
    },
  };
}

const zendeskEventSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  subject: z.string().optional(),
  detail: z.object({ id: idSchema }).partial().optional(),
  event: z
    .object({
      current: z.string().nullable().optional(),
      previous: z.string().nullable().optional(),
      comment: z
        .object({
          body: z.string().optional(),
          is_public: z.boolean().optional(),
          author: z.object({ is_staff: z.boolean().optional() }).optional(),
        })
        .optional(),
    })
    .optional(),
});

const CLOSED_STATUSES = new Set(["SOLVED", "CLOSED"]);
const SUBJECT_TICKET = /^zen:ticket:(\d+)$/;

/**
 * Zendesk ticket event webhooks (`zen:event-type:ticket.*`, one event per
 * delivery). Public comments by staff become agent replies; solved/closed
 * resumes the AI and a reopened ticket hands the conversation back.
 * Returns null for a body that is not a Zendesk event.
 */
export function parseZendeskWebhook(
  body: unknown,
): HelpdeskWebhookEvent[] | null {
  const parsed = zendeskEventSchema.safeParse(body);
  if (!parsed.success) return null;
  const data = parsed.data;
  const ticketId =
    data.detail?.id ?? SUBJECT_TICKET.exec(data.subject ?? "")?.[1];
  if (!ticketId) return null;
  const base = { deliveryId: data.id, ticketId };

  if (data.type === "zen:event-type:ticket.comment_added") {
    const comment = data.event?.comment;
    const text = comment?.body?.trim();
    if (!comment?.is_public || !comment.author?.is_staff || !text) return [];
    return [{ ...base, type: "agent_reply", body: text }];
  }

  if (data.type === "zen:event-type:ticket.status_changed") {
    const current = data.event?.current?.toUpperCase() ?? "";
    const previous = data.event?.previous?.toUpperCase() ?? "";
    if (CLOSED_STATUSES.has(current)) return [{ ...base, type: "resolved" }];
    if (current && CLOSED_STATUSES.has(previous)) {
      return [{ ...base, type: "reopened" }];
    }
  }
  return [];
}
