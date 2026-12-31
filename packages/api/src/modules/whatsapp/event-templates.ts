/**
 * WhatsApp templates sent on their own on store and booking events (#532).
 *
 * The owner maps an event (new order, order shipped, appointment booked) to
 * a template on one connection, choosing the event value that fills each
 * `{{n}}`, and can switch it off. When the event happens,
 * `dispatchWhatsAppEvent` (in the caller's transaction):
 *
 * 1. does nothing unless an enabled mapping exists for it (no log row);
 * 2. finds the customer's thread on a mapped number. Opt-in rule: only a
 *    customer who already wrote to that number (their thread holds a message
 *    of theirs) is messaged; a phone that never wrote, even one a campaign
 *    reached, is `no_opt_in`, never cold-messaged;
 * 3. skips a contact who opted out on that number, a template with no
 *    approved language, and a value the template needs but the event lacks;
 * 4. stores the filled template as a `pending` agent message and queues it
 *    through the outbox (which checks opt-out again before sending).
 *
 * Every handled event leaves one `whatsapp_event_send` row (queued or
 * skipped with the reason): the send log, and the idempotency guard, so a
 * repeated event (a webhook retry) sends nothing.
 */
import * as z from "zod";

import { and, asc, desc, eq, inArray, like, ne, or, sql } from "@workspace/db";
import {
  agent,
  channelConnection,
  contact,
  conversation,
  message,
  whatsappEventSend,
  whatsappEventTemplate,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  HttpStatusCode,
  isWhatsAppEvent,
  WHATSAPP_EVENT_VARIABLES,
} from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent, recordCommittedAuditEvent } from "../audit/service";
import { lockChatAfterContact } from "../privacy/contact-links";
import { sendWhatsAppMessage } from "./outbox";
import {
  findTemplate,
  MAX_TEMPLATE_PARAMETER_CHARS,
  renderTemplateBody,
} from "./templates";
import {
  getWhatsAppThreadState,
  parseWhatsAppThreadKey,
  whatsappThreadKey,
} from "./window";

import type { AuditTx } from "../audit/service";
import type { WhatsAppTemplatePayload } from "./outbox";
import type { TemplateActor } from "./templates";
import type {
  WhatsAppEvent,
  WhatsAppEventSkipReason,
  WhatsAppEventVariable,
} from "@workspace/shared/constants";

const SEND_LOG_LIMIT = 50;

export const upsertEventTemplateSchema = z.object({
  templateId: z.string().trim().min(1).max(128),
  /** The event value for `{{1}}`, `{{2}}`, ... in order. */
  variables: z.array(z.string().trim().min(1).max(64)).max(50),
  enabled: z.boolean().default(true),
});

type MappingRow = typeof whatsappEventTemplate.$inferSelect;

function serializeEventTemplate(row: MappingRow) {
  return {
    id: row.id,
    connectionId: row.connectionId,
    event: row.event,
    templateId: row.templateId,
    variables: row.variables,
    enabled: row.enabled,
    updatedAt: row.updatedAt,
  };
}

function notFound(what: string) {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: `${what} not found`,
  });
}

function eventOf(raw: string): WhatsAppEvent {
  if (!isWhatsAppEvent(raw)) throw notFound("Event");
  return raw;
}

async function assertConnection(workspaceId: string, connectionId: string) {
  const [row] = await db
    .select({ id: channelConnection.id })
    .from(channelConnection)
    .where(
      and(
        eq(channelConnection.id, connectionId),
        eq(channelConnection.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!row) throw notFound("WhatsApp connection");
}

export async function listEventTemplates(
  workspaceId: string,
  connectionId: string,
) {
  await assertConnection(workspaceId, connectionId);
  const rows = await db
    .select()
    .from(whatsappEventTemplate)
    .where(
      and(
        eq(whatsappEventTemplate.workspaceId, workspaceId),
        eq(whatsappEventTemplate.connectionId, connectionId),
      ),
    )
    .orderBy(whatsappEventTemplate.event);
  return rows.map(serializeEventTemplate);
}

/**
 * Maps an event to a template of the same connection. Every value must be
 * one the event has, one per template variable (Meta needs them all).
 */
export async function upsertEventTemplate(
  actor: TemplateActor,
  connectionId: string,
  rawEvent: string,
  input: z.infer<typeof upsertEventTemplateSchema>,
) {
  const event = eventOf(rawEvent);
  await assertConnection(actor.workspaceId, connectionId);
  const template = await findTemplate(
    db,
    actor.workspaceId,
    connectionId,
    input.templateId,
  );
  const allowed: readonly string[] = WHATSAPP_EVENT_VARIABLES[event];
  if (input.variables.some((name) => !allowed.includes(name))) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "whatsapp.event_variable_invalid",
      message: `This event can fill: ${allowed.join(", ")}`,
    });
  }
  if (input.variables.length !== template.variableCount) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "whatsapp.event_variables_count",
      message: `Choose one value for each of the template's ${template.variableCount} variables`,
    });
  }

  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(whatsappEventTemplate)
      .values({
        workspaceId: actor.workspaceId,
        connectionId,
        event,
        templateId: template.id,
        variables: input.variables,
        enabled: input.enabled,
        createdBy: actor.userId,
      })
      .onConflictDoUpdate({
        target: [
          whatsappEventTemplate.connectionId,
          whatsappEventTemplate.event,
        ],
        set: {
          templateId: template.id,
          variables: input.variables,
          enabled: input.enabled,
          updatedAt: sql`now()`,
        },
        setWhere: eq(whatsappEventTemplate.workspaceId, actor.workspaceId),
      })
      .returning();
    if (!row) throw notFound("WhatsApp connection");
    await recordAuditEvent(
      {
        workspaceId: actor.workspaceId,
        actorType: "user",
        actorId: actor.userId,
        action: "whatsapp.event_template_saved",
        resourceType: "whatsapp_template",
        resourceId: template.id,
        ipAddress: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
        diff: {
          connectionId,
          event,
          name: template.name,
          variables: input.variables,
          enabled: input.enabled,
        },
      },
      tx,
    );
    return serializeEventTemplate(row);
  });
}

export async function deleteEventTemplate(
  actor: TemplateActor,
  connectionId: string,
  rawEvent: string,
) {
  const event = eventOf(rawEvent);
  await assertConnection(actor.workspaceId, connectionId);
  await db.transaction(async (tx) => {
    const [row] = await tx
      .delete(whatsappEventTemplate)
      .where(
        and(
          eq(whatsappEventTemplate.workspaceId, actor.workspaceId),
          eq(whatsappEventTemplate.connectionId, connectionId),
          eq(whatsappEventTemplate.event, event),
        ),
      )
      .returning();
    if (!row) throw notFound("Event template");
    await recordAuditEvent(
      {
        workspaceId: actor.workspaceId,
        actorType: "user",
        actorId: actor.userId,
        action: "whatsapp.event_template_removed",
        resourceType: "whatsapp_template",
        resourceId: row.templateId,
        ipAddress: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
        diff: { connectionId, event },
      },
      tx,
    );
  });
}

/** The latest handled events, with the message's current delivery state. */
export async function listEventSends(workspaceId: string) {
  return db
    .select({
      id: whatsappEventSend.id,
      event: whatsappEventSend.event,
      status: whatsappEventSend.status,
      reason: whatsappEventSend.reason,
      connectionId: whatsappEventSend.connectionId,
      conversationId: message.conversationId,
      contactPhone: contact.phone,
      deliveryStatus: message.deliveryStatus,
      createdAt: whatsappEventSend.createdAt,
    })
    .from(whatsappEventSend)
    .leftJoin(
      contact,
      and(
        eq(contact.id, whatsappEventSend.contactId),
        eq(contact.workspaceId, workspaceId),
      ),
    )
    .leftJoin(message, eq(message.id, whatsappEventSend.messageId))
    .where(eq(whatsappEventSend.workspaceId, workspaceId))
    .orderBy(desc(whatsappEventSend.createdAt), desc(whatsappEventSend.id))
    .limit(SEND_LOG_LIMIT);
}

// ---------------------------------------------------------------------------
// Data requests from an event's source (e.g. a Shopify store's redact)
// ---------------------------------------------------------------------------

/**
 * What a source still uses: one workspace's events logged since `since`
 * (e.g. a store installed again in that workspace since).
 */
export interface EventSendKeep {
  workspaceId: string;
  since: Date;
}

/**
 * Which logged events a request is about: exact keys, or a key prefix (but
 * not those `keep` names).
 */
export type EventSendSelector =
  | { eventKeys: readonly string[] }
  | { eventKeyPrefix: string; keep?: EventSendKeep };

/** The audit event each workspace gets; counts are added to `diff`. */
export interface EventSendAudit {
  action: string;
  resourceType: string;
  resourceId: string;
  diff: Record<string, unknown>;
}

export interface EventSendsFound {
  workspaceId: string;
  sends: number;
  /** The conversations holding the messages these events queued. */
  conversationIds: string[];
}

function eventKeyMatch(selector: EventSendSelector) {
  if ("eventKeys" in selector) {
    return inArray(whatsappEventSend.eventKey, [...selector.eventKeys]);
  }
  const escaped = selector.eventKeyPrefix.replace(/[\\%_]/g, "\\$&");
  const prefixed = like(whatsappEventSend.eventKey, `${escaped}%`);
  if (!selector.keep) return prefixed;
  // `created_at` is the session's local time: compared as an instant.
  return and(
    prefixed,
    or(
      ne(whatsappEventSend.workspaceId, selector.keep.workspaceId),
      sql`${whatsappEventSend.createdAt}::timestamptz < ${selector.keep.since.toISOString()}::timestamptz`,
    ),
  );
}

/**
 * Tells each workspace that logged these events where their data is: a
 * counts-and-ids audit event (`audit.action`) naming the conversations that
 * hold the messages they queued, so the owner can answer the request.
 * Across workspaces: a key names its source. Returns what was found.
 */
export async function reportEventSends(
  selector: EventSendSelector,
  audit: EventSendAudit,
): Promise<EventSendsFound[]> {
  if ("eventKeys" in selector && selector.eventKeys.length === 0) return [];
  const rows = await db
    .select({
      workspaceId: whatsappEventSend.workspaceId,
      conversationId: conversation.id,
    })
    .from(whatsappEventSend)
    .leftJoin(message, eq(message.id, whatsappEventSend.messageId))
    .leftJoin(
      conversation,
      and(
        eq(conversation.id, message.conversationId),
        eq(conversation.workspaceId, whatsappEventSend.workspaceId),
      ),
    )
    .where(eventKeyMatch(selector));
  const found = new Map<string, EventSendsFound>();
  for (const row of rows) {
    const entry = found.get(row.workspaceId) ?? {
      workspaceId: row.workspaceId,
      sends: 0,
      conversationIds: [],
    };
    entry.sends += 1;
    if (
      row.conversationId &&
      !entry.conversationIds.includes(row.conversationId)
    ) {
      entry.conversationIds.push(row.conversationId);
    }
    found.set(row.workspaceId, entry);
  }
  for (const entry of found.values()) {
    await recordCommittedAuditEvent({
      workspaceId: entry.workspaceId,
      actorType: "system",
      action: audit.action,
      resourceType: audit.resourceType,
      resourceId: audit.resourceId,
      diff: {
        ...audit.diff,
        sends: entry.sends,
        conversationIds: entry.conversationIds,
      },
    });
  }
  return [...found.values()];
}

/**
 * Locks the conversations these events wrote in, before any of their rows:
 * the order of every other delete (contact erase, the retention sweep, an
 * agent delete). Deleting a message on its own also locks its conversation
 * (`keep_message_usage`, #1026), so the other order deadlocks. Their agents
 * first: an agent's delete reaches its conversations in no fixed order.
 */
async function lockEventSendConversations(
  tx: AuditTx,
  selector: EventSendSelector,
): Promise<void> {
  const ids = tx
    .select({ id: message.conversationId })
    .from(whatsappEventSend)
    .innerJoin(message, eq(message.id, whatsappEventSend.messageId))
    .where(eventKeyMatch(selector));
  await tx
    .select({ id: agent.id })
    .from(agent)
    .where(
      inArray(
        agent.id,
        tx
          .select({ id: conversation.agentId })
          .from(conversation)
          .where(inArray(conversation.id, ids)),
      ),
    )
    .orderBy(asc(agent.id))
    .for("key share");
  await tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(inArray(conversation.id, ids))
    .orderBy(asc(conversation.id))
    .for("key share");
}

/**
 * Erases what these logged events kept, in every workspace (a key names its
 * source): each send-log row, and the message it queued, whose text and
 * template values came from the event (a send still queued goes with it).
 * Each workspace gets a counts-only audit event (`audit.action`). Repeating
 * it finds nothing. Returns the workspaces erased in.
 */
export async function eraseEventSends(
  selector: EventSendSelector,
  audit: EventSendAudit,
): Promise<{ workspaceId: string; sends: number; messages: number }[]> {
  if ("eventKeys" in selector && selector.eventKeys.length === 0) return [];
  return db.transaction(async (tx) => {
    await lockEventSendConversations(tx, selector);
    const rows = await tx
      .delete(whatsappEventSend)
      .where(eventKeyMatch(selector))
      .returning({
        workspaceId: whatsappEventSend.workspaceId,
        messageId: whatsappEventSend.messageId,
      });
    const byWorkspace = new Map<
      string,
      { sends: number; messageIds: string[] }
    >();
    for (const row of rows) {
      const entry = byWorkspace.get(row.workspaceId) ?? {
        sends: 0,
        messageIds: [],
      };
      entry.sends += 1;
      if (row.messageId) entry.messageIds.push(row.messageId);
      byWorkspace.set(row.workspaceId, entry);
    }
    const erased: { workspaceId: string; sends: number; messages: number }[] =
      [];
    for (const [workspaceId, { sends, messageIds }] of byWorkspace) {
      const messages = messageIds.length
        ? await tx
            .delete(message)
            .where(
              and(
                inArray(message.id, messageIds),
                inArray(
                  message.conversationId,
                  tx
                    .select({ id: conversation.id })
                    .from(conversation)
                    .where(eq(conversation.workspaceId, workspaceId)),
                ),
              ),
            )
            .returning({ id: message.id })
        : [];
      await recordAuditEvent(
        {
          workspaceId,
          actorType: "system",
          action: audit.action,
          resourceType: audit.resourceType,
          resourceId: audit.resourceId,
          diff: { ...audit.diff, sends, messages: messages.length },
        },
        tx,
      );
      erased.push({ workspaceId, sends, messages: messages.length });
    }
    return erased;
  });
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

export type WhatsAppEventValues = Partial<
  Record<WhatsAppEventVariable, string | null | undefined>
>;

export interface WhatsAppEventInput {
  workspaceId: string;
  event: WhatsAppEvent;
  /** Unique per event within the workspace: the idempotency key. */
  eventKey: string;
  /**
   * Who to tell: a phone number from the event (store orders), or the
   * WhatsApp conversation it happened in (bookings).
   */
  target: { phone: string | null } | { conversationId: string };
  /** The customer's language (`ar`, `en-US`); null: the mapped template's. */
  language: string | null;
  /** The event's values, in the template language that was chosen. */
  values: (context: {
    language: string;
    contactName: string | null;
  }) => WhatsAppEventValues;
}

export type WhatsAppEventOutcome =
  | { outcome: "not_configured" }
  | { outcome: "repeated" }
  | { outcome: "queued"; messageId: string }
  | { outcome: "skipped"; reason: WhatsAppEventSkipReason };

interface Thread {
  conversationId: string;
  connectionId: string;
  contactId: string;
  contactName: string | null;
}

/** A phone from a store or form, as E.164 (`+9665...`); null if unusable. */
export function internationalPhone(
  raw: string | null | undefined,
): string | null {
  const compact = raw?.replace(/[\s().-]/g, "") ?? "";
  const international = compact.startsWith("00")
    ? `+${compact.slice(2)}`
    : compact;
  // Without a country code the number is ambiguous: never guess one. E.164,
  // the form WhatsApp contacts are stored in (`+` and the WhatsApp id).
  return /^\+[1-9]\d{6,14}$/.test(international) ? international : null;
}

/** A template parameter: no line breaks or tabs (Meta refuses them). */
function oneLine(value: string | null | undefined): string {
  return (
    value?.replace(/\s+/g, " ").trim().slice(0, MAX_TEMPLATE_PARAMETER_CHARS) ??
    ""
  );
}

export async function dispatchWhatsAppEvent(
  tx: AuditTx,
  input: WhatsAppEventInput,
): Promise<WhatsAppEventOutcome> {
  const mappings = await tx
    .select({
      connectionId: whatsappEventTemplate.connectionId,
      templateId: whatsappEventTemplate.templateId,
      variables: whatsappEventTemplate.variables,
    })
    .from(whatsappEventTemplate)
    .innerJoin(
      channelConnection,
      and(
        eq(channelConnection.id, whatsappEventTemplate.connectionId),
        eq(channelConnection.workspaceId, input.workspaceId),
      ),
    )
    .where(
      and(
        eq(whatsappEventTemplate.workspaceId, input.workspaceId),
        eq(whatsappEventTemplate.event, input.event),
        eq(whatsappEventTemplate.enabled, true),
        ne(channelConnection.status, "disabled"),
      ),
    );
  if (mappings.length === 0) return { outcome: "not_configured" };

  let thread: Thread | null = null;
  let skip: WhatsAppEventSkipReason | null = null;
  if ("conversationId" in input.target) {
    thread = await conversationThread(
      tx,
      input.workspaceId,
      input.target.conversationId,
    );
    // Not a WhatsApp thread, or its number has no mapping for this event.
    if (
      !thread ||
      !mappings.some((m) => m.connectionId === thread?.connectionId)
    ) {
      return { outcome: "not_configured" };
    }
  } else {
    const phone = internationalPhone(input.target.phone);
    if (!phone) skip = "no_phone";
    else {
      thread = await phoneThread(
        tx,
        input.workspaceId,
        phone,
        mappings.map((m) => m.connectionId),
      );
      if (!thread) skip = "no_opt_in";
    }
  }

  // One handling per event: a concurrent delivery waits here, then sees the
  // first one's log row.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`wa-event:${input.workspaceId}:${input.eventKey}`}))`,
  );
  const [seen] = await tx
    .select({ id: whatsappEventSend.id })
    .from(whatsappEventSend)
    .where(
      and(
        eq(whatsappEventSend.workspaceId, input.workspaceId),
        eq(whatsappEventSend.eventKey, input.eventKey),
      ),
    )
    .limit(1);
  if (seen) return { outcome: "repeated" };

  const log = async (
    outcome: Exclude<WhatsAppEventOutcome, { outcome: "not_configured" }>,
    messageId: string | null = null,
  ) => {
    await tx.insert(whatsappEventSend).values({
      workspaceId: input.workspaceId,
      event: input.event,
      eventKey: input.eventKey,
      status: outcome.outcome === "queued" ? "queued" : "skipped",
      reason: outcome.outcome === "skipped" ? outcome.reason : null,
      connectionId: thread?.connectionId ?? null,
      contactId: thread?.contactId ?? null,
      messageId,
    });
    return outcome;
  };
  const skipped = (reason: WhatsAppEventSkipReason, messageId?: string) =>
    log({ outcome: "skipped", reason }, messageId);

  if (skip || !thread) return skipped(skip ?? "no_opt_in");
  const mapping = mappings.find((m) => m.connectionId === thread.connectionId);
  if (!mapping) return skipped("no_opt_in");

  const state = await getWhatsAppThreadState(
    tx,
    input.workspaceId,
    thread.conversationId,
  );
  if (!state || state.optedOut) return skipped("opted_out");

  const template = await approvedTemplate(tx, {
    workspaceId: input.workspaceId,
    connectionId: thread.connectionId,
    templateId: mapping.templateId,
    language: input.language,
  });
  if (!template) return skipped("template_not_approved");
  if (template.variableCount > mapping.variables.length) {
    return skipped("template_variables");
  }

  const language = template.languageCode.split("_")[0] ?? "en";
  const values = input.values({ language, contactName: thread.contactName });
  const parameters = mapping.variables
    .slice(0, template.variableCount)
    .map((name) => oneLine(values[name as WhatsAppEventVariable]));
  if (parameters.some((value) => !value)) return skipped("missing_value");

  const payload: WhatsAppTemplatePayload = {
    templateId: template.id,
    name: template.name,
    languageCode: template.languageCode,
    category: template.category,
    parameters,
  };
  const [saved] = await tx
    .insert(message)
    .values({
      conversationId: thread.conversationId,
      senderType: "agent",
      content: renderTemplateBody(template.bodyText, parameters),
      deliveryStatus: "pending",
      metadata: {
        whatsappTemplate: payload,
        whatsappEvent: { event: input.event, eventKey: input.eventKey },
      },
      createdAt: sql`clock_timestamp()`,
    })
    .returning({ id: message.id });
  if (!saved) throw new Error("Failed to store the event template message");
  await tx
    .update(conversation)
    .set({ lastMessageAt: sql`clock_timestamp()` })
    .where(
      and(
        eq(conversation.id, thread.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    );

  const queued = await sendWhatsAppMessage(tx, {
    workspaceId: input.workspaceId,
    messageId: saved.id,
  });
  // The outbox refused it (an opt-out recorded meanwhile): stored `failed`.
  if (!queued.queued) return skipped("opted_out", saved.id);
  return log({ outcome: "queued", messageId: saved.id }, saved.id);
}

/**
 * The WhatsApp thread of a conversation of this workspace, if it is one,
 * locked after its contact (issue #1220): the message and the log row point
 * at both, and a contact merge locks them in that order.
 */
async function conversationThread(
  tx: AuditTx,
  workspaceId: string,
  conversationId: string,
): Promise<Thread | null> {
  await lockChatAfterContact(tx, { workspaceId, conversationId });
  const [conv] = await tx
    .select({
      visitorId: conversation.visitorId,
      contactName: contact.name,
    })
    .from(conversation)
    .leftJoin(
      contact,
      and(
        eq(contact.id, conversation.contactId),
        eq(contact.workspaceId, workspaceId),
      ),
    )
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.channel, "whatsapp"),
      ),
    )
    .limit(1);
  const key = conv ? parseWhatsAppThreadKey(conv.visitorId) : null;
  if (!conv || !key) return null;
  return {
    conversationId,
    ...key,
    contactName: conv.contactName ?? null,
  };
}

/**
 * The most recent thread this phone's contact has on one of `connectionIds`
 * where the customer wrote to that number. A campaign (#531) also opens a
 * thread, holding only our message: that is no opt-in. The contact stays
 * locked, before its thread is written to (issue #1220).
 */
async function phoneThread(
  tx: AuditTx,
  workspaceId: string,
  phone: string,
  connectionIds: string[],
): Promise<Thread | null> {
  const ofPhone = () =>
    tx
      .select({ id: contact.id, name: contact.name })
      .from(contact)
      .where(
        and(eq(contact.workspaceId, workspaceId), eq(contact.phone, phone)),
      )
      .limit(1)
      .for("key share");
  // Nothing after waiting for a merge that moved the phone to the kept
  // contact: the second read finds that one.
  const found = (await ofPhone())[0] ?? (await ofPhone())[0];
  if (!found) return null;
  const keys = connectionIds.map((id) => whatsappThreadKey(id, found.id));
  const wroteOn = tx
    .selectDistinct({ visitorId: conversation.visitorId })
    .from(conversation)
    .innerJoin(message, eq(message.conversationId, conversation.id))
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.contactId, found.id),
        inArray(conversation.visitorId, keys),
        eq(message.senderType, "visitor"),
      ),
    );
  const [conv] = await tx
    .select({ id: conversation.id, visitorId: conversation.visitorId })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.contactId, found.id),
        eq(conversation.channel, "whatsapp"),
        inArray(conversation.visitorId, wroteOn),
      ),
    )
    .orderBy(
      sql`${conversation.lastMessageAt} desc nulls last`,
      desc(conversation.createdAt),
    )
    .limit(1);
  const key = conv ? parseWhatsAppThreadKey(conv.visitorId) : null;
  if (!conv || !key) return null;
  return { conversationId: conv.id, ...key, contactName: found.name };
}

/**
 * The approved language of the mapped template (same name on the same
 * number) that fits the customer: their language, else the mapped one, else
 * any approved one. Null when none is approved.
 */
async function approvedTemplate(
  tx: AuditTx,
  input: {
    workspaceId: string;
    connectionId: string;
    templateId: string;
    language: string | null;
  },
) {
  const [mapped] = await tx
    .select({ id: whatsappTemplate.id, name: whatsappTemplate.name })
    .from(whatsappTemplate)
    .where(
      and(
        eq(whatsappTemplate.id, input.templateId),
        eq(whatsappTemplate.workspaceId, input.workspaceId),
        eq(whatsappTemplate.connectionId, input.connectionId),
      ),
    )
    .limit(1);
  if (!mapped) return null;
  const approved = await tx
    .select()
    .from(whatsappTemplate)
    .where(
      and(
        eq(whatsappTemplate.workspaceId, input.workspaceId),
        eq(whatsappTemplate.connectionId, input.connectionId),
        eq(whatsappTemplate.name, mapped.name),
        eq(whatsappTemplate.status, "approved"),
      ),
    )
    .orderBy(whatsappTemplate.languageCode);
  const wanted = input.language?.toLowerCase().split(/[-_]/)[0];
  return (
    (wanted
      ? approved.find(
          (row) =>
            row.languageCode === wanted ||
            row.languageCode.startsWith(`${wanted}_`),
        )
      : undefined) ??
    approved.find((row) => row.id === mapped.id) ??
    approved[0] ??
    null
  );
}
