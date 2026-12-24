/**
 * Keeps what a deleted conversation leaves behind findable by a contact
 * erase (issue #1027). Tool calls, unanswered questions and leads outlive a
 * conversation with their link to it cleared, and notifications and webhook
 * bodies only name its id. Before the conversation goes, its contact's id is
 * written on those rows.
 */
import { and, asc, eq, inArray, isNull, sql } from "@workspace/db";
import {
  appointmentRequest,
  contact,
  conversation,
  lead,
  notification,
  outboxEvent,
  toolInvocation,
  unresolvedInquiry,
} from "@workspace/db/schema";

import type { AuditTx } from "../audit/service";
import type { SQL } from "@workspace/db";

/**
 * Channels whose visitor id is one browser's own, made by Baynun's widget or
 * hosted page. The API's defaults to one per API key, so it never links.
 */
export const VISITOR_CHANNELS = ["widget", "hosted"] as const;

/** The conversation id in a webhook body (JSON from `enqueueWebhookEvent`). */
export const outboxConversationId = sql`(${outboxEvent.body}::jsonb #>> '{data,conversationId}')`;

/**
 * The contact each conversation of `scope` belongs to, by the rules of a
 * contact erase: its own link, its parent ticket's, or the contact the same
 * browser left its details for (the first one, when there are several).
 */
function chatContacts(tx: AuditTx, scope: SQL) {
  const channels = sql.join(
    VISITOR_CHANNELS.map((channel) => sql`${channel}`),
    sql`, `,
  );
  // Written with table names: drizzle leaves them out of a one-table select,
  // and an inner column of the same name would win.
  const contactOf = (chat: SQL) =>
    sql`coalesce(${chat}.contact_id, (select v.id from ${contact} v where v.workspace_id = ${chat}.workspace_id and v.visitor_id = ${chat}.visitor_id and v.channel = ${chat}.channel and v.channel in (${channels}) order by v.created_at, v.id limit 1))`;
  return tx
    .select({
      conversationId: sql<string>`${conversation.id}`.as("chat_id"),
      workspaceId: sql<string>`${conversation.workspaceId}`.as("chat_ws"),
      contactId: sql<
        string | null
      >`coalesce(${contactOf(sql`conversation`)}, (select ${contactOf(sql`p`)} from ${conversation} p where p.id = conversation.parent_conversation_id and p.workspace_id = conversation.workspace_id))`.as(
        "chat_contact",
      ),
    })
    .from(conversation)
    .where(scope);
}

/**
 * Share-locks the contacts of these conversations and returns whose each is.
 * Call it before locking the conversations: a contact erase locks its
 * contact first, so the other order can deadlock with it.
 */
export async function lockChatContacts(
  tx: AuditTx,
  scope: SQL,
): Promise<Map<string, string | null>> {
  const owners = await readChatContacts(tx, scope);
  const chats = chatContacts(tx, scope).as("chats");
  await tx
    .select({ id: contact.id })
    .from(contact)
    .where(inArray(contact.id, tx.select({ id: chats.contactId }).from(chats)))
    .orderBy(asc(contact.id))
    .for("key share");
  return owners;
}

export async function readChatContacts(
  tx: AuditTx,
  scope: SQL,
): Promise<Map<string, string | null>> {
  const rows = await chatContacts(tx, scope);
  return new Map(rows.map((row) => [row.conversationId, row.contactId]));
}

/**
 * Writes the contact on everything that outlives the conversations of
 * `scope`, right before they are deleted in the same transaction. A
 * conversation of no known contact leaves nothing to write.
 */
export async function keepContactLinks(tx: AuditTx, scope: SQL): Promise<void> {
  const chats = chatContacts(tx, scope).as("chats");

  await tx
    .update(conversation)
    .set({ contactId: sql`${chats.contactId}` })
    .from(chats)
    .where(
      and(
        eq(conversation.parentConversationId, chats.conversationId),
        eq(conversation.workspaceId, chats.workspaceId),
        isNull(conversation.contactId),
      ),
    );
  await tx
    .update(lead)
    .set({ contactId: sql`${chats.contactId}` })
    .from(chats)
    .where(
      and(
        eq(lead.conversationId, chats.conversationId),
        eq(lead.workspaceId, chats.workspaceId),
        isNull(lead.contactId),
      ),
    );
  // A notification points at the chat, or at a lead or booking made in it.
  for (const about of [lead, appointmentRequest] as const) {
    await tx
      .update(notification)
      .set({
        contactId: sql`coalesce(${about.contactId}, ${chats.contactId})`,
      })
      .from(about)
      .innerJoin(
        chats,
        and(
          eq(about.conversationId, chats.conversationId),
          eq(about.workspaceId, chats.workspaceId),
        ),
      )
      .where(
        and(
          eq(notification.resourceRef, about.id),
          eq(notification.workspaceId, about.workspaceId),
        ),
      );
  }
  await tx
    .update(notification)
    .set({ contactId: sql`${chats.contactId}` })
    .from(chats)
    .where(
      and(
        eq(notification.resourceRef, chats.conversationId),
        eq(notification.workspaceId, chats.workspaceId),
      ),
    );
  await tx
    .update(toolInvocation)
    .set({ contactId: sql`${chats.contactId}` })
    .from(chats)
    .where(
      and(
        eq(toolInvocation.conversationId, chats.conversationId),
        eq(toolInvocation.workspaceId, chats.workspaceId),
      ),
    );
  await tx
    .update(outboxEvent)
    .set({ contactId: sql`${chats.contactId}` })
    .from(chats)
    .where(
      and(
        eq(outboxConversationId, chats.conversationId),
        eq(outboxEvent.workspaceId, chats.workspaceId),
      ),
    );
  await tx
    .update(unresolvedInquiry)
    .set({ contactId: sql`${chats.contactId}` })
    .from(chats)
    .where(
      and(
        eq(unresolvedInquiry.lastConversationId, chats.conversationId),
        eq(unresolvedInquiry.workspaceId, chats.workspaceId),
      ),
    );
}
