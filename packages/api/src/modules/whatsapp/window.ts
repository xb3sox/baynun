/**
 * WhatsApp 24-hour customer service window (issue #66, slice 2).
 *
 * Meta: a customer message opens (or resets) a 24-hour window in which the
 * business may send free-form messages; once it closes, only approved
 * templates can be sent.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages
 *
 * The window is derived from stored data, no extra column: the newest
 * `visitor` message across the thread's conversations (one thread per
 * connection + contact, `conversation.visitor_id = wa:<connectionId>:<contactId>`;
 * indexed by `conversation_visitor_idx` and `message_conversation_idx`).
 * Each inbound message counts from Meta's own timestamp (`providerSentAt`,
 * kept from the webhook), or our receipt time if that is earlier or missing,
 * so a delayed webhook never extends the window. A small margin covers clock
 * skew between Meta and us.
 */
import { and, eq, sql } from "@workspace/db";
import { conversation, message, whatsappOptOut } from "@workspace/db/schema";

import type { AuditTx } from "../audit/service";
import type { db } from "@workspace/db/server";

export const SERVICE_WINDOW_MS = 24 * 60 * 60_000;
/** Closes our window this much before Meta's (clock skew). */
export const SERVICE_WINDOW_SAFETY_MS = 60_000;

// `providerSentAt` is written by `toInboundMessage` as an ISO instant (UTC);
// timestamps here are UTC `timestamp without time zone`. Messenger and
// Instagram (issue #107) store theirs the same way and reuse it.
export const inboundAt =
  sql<Date | null>`max(least(${message.createdAt}, coalesce(
  case when ${message.metadata} ->> 'providerSentAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$'
    then (${message.metadata} ->> 'providerSentAt')::timestamptz at time zone 'UTC' end,
  ${message.createdAt})))`.mapWith(message.createdAt);

const THREAD_KEY = /^wa:([^:]+):([^:]+)$/;

/** When free-form replies stop being allowed; null with no inbound message. */
export function serviceWindowClosesAt(lastInboundAt: Date | null): Date | null {
  if (!lastInboundAt) return null;
  return new Date(
    lastInboundAt.getTime() + SERVICE_WINDOW_MS - SERVICE_WINDOW_SAFETY_MS,
  );
}

/** Pure check in epoch milliseconds, so time zones never matter. */
export function isServiceWindowOpen(
  lastInboundAt: Date | null,
  now: Date = new Date(),
): boolean {
  const closesAt = serviceWindowClosesAt(lastInboundAt);
  return closesAt !== null && now.getTime() < closesAt.getTime();
}

/**
 * Thread key: one WhatsApp thread per (connection, contact), so two business
 * numbers of one workspace never share history or handoff state.
 */
export function whatsappThreadKey(connectionId: string, contactId: string) {
  return `wa:${connectionId}:${contactId}`;
}

export function parseWhatsAppThreadKey(
  visitorId: string,
): { connectionId: string; contactId: string } | null {
  const match = THREAD_KEY.exec(visitorId);
  return match?.[1] && match[2]
    ? { connectionId: match[1], contactId: match[2] }
    : null;
}

export interface WhatsAppThreadState {
  connectionId: string;
  contactId: string;
  lastInboundAt: Date | null;
  windowOpen: boolean;
  windowClosesAt: Date | null;
  /** Opted out of business-initiated (template) messages on this number. */
  optedOut: boolean;
}

type Executor = AuditTx | typeof db;

/**
 * Window and opt-out state of a WhatsApp thread, scoped to `workspaceId`.
 * Null when the conversation is not a WhatsApp thread of that workspace.
 */
export async function getWhatsAppThreadState(
  executor: Executor,
  workspaceId: string,
  conversationId: string,
  now: Date = new Date(),
): Promise<WhatsAppThreadState | null> {
  const [conv] = await executor
    .select({
      visitorId: conversation.visitorId,
      channel: conversation.channel,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  const thread =
    conv?.channel === "whatsapp"
      ? parseWhatsAppThreadKey(conv.visitorId)
      : null;
  if (!conv || !thread) return null;

  // Sequential: `executor` may be a transaction (one connection).
  const [inbound] = await executor
    .select({ at: inboundAt })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.visitorId, conv.visitorId),
        eq(conversation.channel, "whatsapp"),
        eq(message.senderType, "visitor"),
      ),
    );
  const [optOut] = await executor
    .select({ id: whatsappOptOut.id })
    .from(whatsappOptOut)
    .where(
      and(
        eq(whatsappOptOut.workspaceId, workspaceId),
        eq(whatsappOptOut.connectionId, thread.connectionId),
        // The chat's contact as of this read: a merge (#1095) since the
        // first one moved the chat and the opt-out together.
        eq(
          whatsappOptOut.contactId,
          sql`(select split_part(c.visitor_id, ':', 3) from ${conversation} c where c.id = ${conversationId} and c.workspace_id = ${workspaceId})`,
        ),
        eq(whatsappOptOut.optedOut, true),
      ),
    )
    .limit(1);
  const lastInboundAt = inbound?.at ?? null;
  return {
    ...thread,
    lastInboundAt,
    windowOpen: isServiceWindowOpen(lastInboundAt, now),
    windowClosesAt: serviceWindowClosesAt(lastInboundAt),
    optedOut: Boolean(optOut),
  };
}
