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
  hmacBase64,
  isFreshTimestamp,
  safeEqual,
  ticketSubject,
  uploadAttachments,
} from "./helpdesk-common";

import type {
  EscalationAttachment,
  IEscalationProvider,
} from "../core/contracts";
import type {
  HelpdeskAdapterOptions,
  HelpdeskWebhookEvent,
} from "./helpdesk-common";

export interface HubspotConfig {
  /** The Hub ID; webhook events of any other portal are ignored. */
  portalId: string;
  /** Private app access token (tickets, contacts, notes and files scopes). */
  accessToken: string;
  /** The app's client secret, which signs its webhooks. */
  clientSecret?: string;
  /**
   * The URLs HubSpot may have called (the public URL and the URL the request
   * arrived on): the v3 signature covers the full request URI.
   */
  webhookUrls?: readonly string[];
}

export const HUBSPOT_SIGNATURE_HEADER = "x-hubspot-signature-v3";
export const HUBSPOT_TIMESTAMP_HEADER = "x-hubspot-request-timestamp";

const VENDOR = "HubSpot";
const BASE_URL = "https://api.hubapi.com";
// HubSpot-defined association types (CRM v4 association type ids).
const TICKET_TO_CONTACT = 16;
const NOTE_TO_TICKET = 228;
// The default ticket pipeline and its "New" stage.
const DEFAULT_PIPELINE = "0";
const NEW_STAGE = "1";
const CLOSED_STAGE = "4";
/** File manager folder for the visitors' files (private access). */
const FILES_FOLDER = "/baynun-handoffs";

const idSchema = z.union([z.string(), z.number()]).transform(String);
const objectSchema = z.object({ id: idSchema });
const searchSchema = z.object({ results: z.array(objectSchema) });

/**
 * Checks the access token and its tickets scope with one authenticated
 * read (a ticket search for one result).
 */
export async function verifyHubspotCredentials(
  config: Pick<HubspotConfig, "accessToken">,
  options: HelpdeskAdapterOptions = {},
): Promise<void> {
  await helpdeskRequest(
    {
      fetchFn: options.fetchImpl ?? fetch,
      vendor: VENDOR,
      action: "verify credentials",
      url: `${BASE_URL}/crm/v3/objects/tickets/search`,
      method: "POST",
      headers: { authorization: `Bearer ${config.accessToken}` },
      body: { limit: 1, properties: ["subject"] },
    },
    searchSchema,
  );
}

/**
 * HubSpot handoff: the visitor's contact is found or created by email and
 * associated with a new ticket in the default pipeline whose description is
 * the transcript. Follow-up visitor messages are notes on the ticket.
 * HubSpot sends no webhook for ticket notes, so only closing the ticket
 * (`hs_pipeline_stage` or `closed_date`) syncs back: it resumes the AI.
 */
export function createHubspotEscalationAdapter(
  config: HubspotConfig,
  options: HelpdeskAdapterOptions = {},
): IEscalationProvider {
  const fetchFn = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const headers = { authorization: `Bearer ${config.accessToken}` };
  const post = <T>(
    action: string,
    path: string,
    schema: z.ZodType<T>,
    body: unknown,
  ) =>
    helpdeskRequest(
      {
        fetchFn,
        vendor: VENDOR,
        action,
        url: `${BASE_URL}${path}`,
        method: "POST",
        headers,
        body,
      },
      schema,
    );

  const findOrCreateContact = async (
    email: string,
    name: string | undefined,
  ): Promise<string> => {
    const found = await post(
      "find contact",
      "/crm/v3/objects/contacts/search",
      searchSchema,
      {
        filterGroups: [
          {
            filters: [{ propertyName: "email", operator: "EQ", value: email }],
          },
        ],
        properties: ["email"],
        limit: 1,
      },
    );
    const existing = found.results[0];
    if (existing) return existing.id;
    const created = await post(
      "create contact",
      "/crm/v3/objects/contacts",
      objectSchema,
      { properties: { email, ...(name ? { firstname: name } : {}) } },
    );
    return created.id;
  };

  /** Each visitor file in the file manager (private), for a note. */
  const uploadFiles = (attachments?: readonly EscalationAttachment[]) =>
    uploadAttachments(VENDOR, attachments, async (att) => {
      const form = new FormData();
      form.append("file", fileBlob(att), att.filename);
      form.append("folderPath", FILES_FOLDER);
      form.append("options", JSON.stringify({ access: "PRIVATE" }));
      const file = await helpdeskRequest(
        {
          fetchFn,
          vendor: VENDOR,
          action: "upload attachment",
          url: `${BASE_URL}/files/v3/files`,
          method: "POST",
          headers,
          form,
        },
        objectSchema,
      );
      return file.id;
    });

  /** A note on the ticket, with the uploaded files attached. */
  const addNote = (ticketId: string, body: string, fileIds: string[]) =>
    post("add note", "/crm/v3/objects/notes", objectSchema, {
      properties: {
        hs_note_body: body,
        hs_timestamp: new Date(now()).toISOString(),
        ...(fileIds.length > 0 ? { hs_attachment_ids: fileIds.join(";") } : {}),
      },
      associations: [
        {
          to: { id: ticketId },
          types: [
            {
              associationCategory: "HUBSPOT_DEFINED",
              associationTypeId: NOTE_TO_TICKET,
            },
          ],
        },
      ],
    });

  return {
    kind: "helpdesk",
    checkAvailability: async (workspaceId) => {
      assertWorkspaceId(workspaceId);
      return { available: false, onlineAgents: 0 };
    },

    async createHandoff(input) {
      const parsed = escalationHandoffInputSchema.parse(input);
      assertWorkspaceId(parsed.workspaceId);

      // HubSpot contacts are keyed by email: without one the visitor's
      // details stay in the ticket text instead of a duplicate contact.
      const contactId = parsed.customer.email
        ? await findOrCreateContact(
            parsed.customer.email,
            parsed.customer.name?.trim() || undefined,
          )
        : undefined;
      const files = await uploadFiles(parsed.attachments);

      const ticket = await post(
        "create ticket",
        "/crm/v3/objects/tickets",
        objectSchema,
        {
          properties: {
            subject: ticketSubject(parsed),
            content: buildHandoffTranscript(parsed, files.attached),
            hs_pipeline: DEFAULT_PIPELINE,
            hs_pipeline_stage: NEW_STAGE,
          },
          associations: contactId
            ? [
                {
                  to: { id: contactId },
                  types: [
                    {
                      associationCategory: "HUBSPOT_DEFINED",
                      associationTypeId: TICKET_TO_CONTACT,
                    },
                  ],
                },
              ]
            : [],
        },
      );
      // Tickets take files through a note. The ticket exists already: a
      // failed note is logged, not a failed handoff.
      if (files.uploaded.length > 0) {
        await addNote(
          ticket.id,
          "Files the customer shared in the chat.",
          files.uploaded,
        ).catch((error: unknown) => {
          logger.warn(
            { vendor: VENDOR, status: helpdeskErrorStatus(error) ?? null },
            "Attaching the handoff files to the ticket failed",
          );
        });
      }

      return {
        externalConversationId: ticket.id,
        inboxId: "hubspot",
        status: "queued",
        onlineAgents: 0,
        available: false,
      };
    },

    async sendMessage(workspaceId, ticketId, message, attachments) {
      assertWorkspaceId(workspaceId);
      const files = await uploadFiles(attachments);
      await addNote(
        ticketId,
        customerNote(message, attachments, files.attached),
        files.uploaded,
      );
    },

    /**
     * HubSpot v3 signature: base64 HMAC-SHA256 with the client secret over
     * `POST` + request URI + raw body + timestamp (ms). Requests older than
     * five minutes are refused.
     */
    verifyWebhookSignature(signature, payload, timestampHeader) {
      if (!config.clientSecret || !signature || !timestampHeader) return false;
      const timestamp = timestampHeader.trim();
      if (!/^\d{1,15}$/.test(timestamp)) return false;
      if (!isFreshTimestamp(Number(timestamp), now())) return false;
      const secret = config.clientSecret;
      return (config.webhookUrls ?? []).some((uri) =>
        safeEqual(
          hmacBase64(secret, `POST${uri}${payload}${timestamp}`),
          signature.trim(),
        ),
      );
    },
  };
}

const hubspotEventSchema = z.object({
  eventId: idSchema,
  portalId: idSchema,
  objectId: idSchema,
  subscriptionType: z.string(),
  propertyName: z.string().optional(),
  propertyValue: z.string().nullable().optional(),
});

/**
 * HubSpot webhook deliveries (an array of events). A ticket moved to the
 * default pipeline's closed stage, or given a close date, is resolved.
 * Events of another portal are dropped. Null for a malformed body.
 */
export function parseHubspotWebhook(
  body: unknown,
  portalId: string,
): HelpdeskWebhookEvent[] | null {
  const parsed = z.array(hubspotEventSchema).safeParse(body);
  if (!parsed.success) return null;
  return parsed.data.flatMap((event): HelpdeskWebhookEvent[] => {
    if (
      event.portalId !== portalId ||
      event.subscriptionType !== "ticket.propertyChange"
    ) {
      return [];
    }
    const closed =
      (event.propertyName === "hs_pipeline_stage" &&
        event.propertyValue === CLOSED_STAGE) ||
      (event.propertyName === "closed_date" && Boolean(event.propertyValue));
    return closed
      ? [
          {
            deliveryId: `${event.portalId}:${event.eventId}`,
            ticketId: event.objectId,
            type: "resolved",
          },
        ]
      : [];
  });
}
