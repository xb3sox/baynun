/**
 * Keeps what a deleted conversation leaves behind findable by a contact
 * erase (issue #1027). Tool calls, unanswered questions and leads outlive a
 * conversation with their link to it cleared, and notifications and webhook
 * bodies only name its id. Before the conversation goes, its contact's id is
 * written on those rows.
 */
import { and, asc, eq, inArray, isNull, or, sql } from "@workspace/db";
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
import type { AnyColumn, SQL } from "@workspace/db";

/**
 * Channels whose visitor id is one browser's own, made by Baynun's widget or
 * hosted page. The API's defaults to one per API key, so it never links.
 */
export const VISITOR_CHANNELS = ["widget", "hosted"] as const;

/** Escapes Postgres refuses in JSON: half an emoji, and the NUL character. */
const BAD_ESCAPE = String.raw`\\u(0000|d[89a-f][0-9a-f]{2})`;
const REPLACEMENT = String.raw`\\ufffd`;

/**
 * The `data` of a webhook body, as `jsonb`. Older bodies can hold an escape
 * Postgres refuses (`enqueueWebhookEvent` now replaces it): it is swapped
 * for one of the same length first, so one bad body stops neither the
 * retention sweep nor an erase.
 */
export const webhookData = (body: SQL) =>
  sql`((case when position(${String.raw`\u`} in ${body}) > 0 then regexp_replace(${body}, ${BAD_ESCAPE}, ${REPLACEMENT}, 'g') else ${body} end)::jsonb -> 'data')`;

/** What finds a contact's conversations. */
export interface ContactSubject {
  id: string;
  visitorId: string | null;
  channel: (typeof conversation.$inferSelect)["channel"] | null;
}

/**
 * The contact's conversations: those linked to it and, for a contact
 * captured on the widget or hosted page, that visitor's chats there that no
 * contact claims (a chat before they left their details, or a later one).
 * A chat linked to another contact is that contact's. Child tickets of any
 * of these (issue #518) go with them, even when their parent had no contact.
 */
export function contactConversations(
  workspaceId: string,
  subject: ContactSubject,
): SQL | undefined {
  const channel = VISITOR_CHANNELS.find((value) => value === subject.channel);
  const sameVisitor =
    subject.visitorId && channel
      ? and(
          isNull(conversation.contactId),
          eq(conversation.visitorId, subject.visitorId),
          eq(conversation.channel, channel),
        )
      : undefined;
  const parentSameVisitor =
    subject.visitorId && channel
      ? sql` or (p.contact_id is null and p.visitor_id = ${subject.visitorId} and p.channel = ${channel})`
      : sql``;
  const childTicket = sql`${conversation.parentConversationId} in (select p.id from ${conversation} p where p.workspace_id = ${workspaceId} and (p.contact_id = ${subject.id}${parentSameVisitor}))`;
  return and(
    eq(conversation.workspaceId, workspaceId),
    or(eq(conversation.contactId, subject.id), sameVisitor, childTicket),
  );
}

/**
 * The contact's leads: linked to it, captured in one of its conversations,
 * or left by the same browser on the same channel when their chat is gone
 * and no contact claims them (the widget's form stores no contact).
 */
export function contactLeads(
  workspaceId: string,
  subject: ContactSubject,
  conversationIds: string[],
): SQL | undefined {
  const channel = VISITOR_CHANNELS.find((value) => value === subject.channel);
  const sameVisitor =
    subject.visitorId && channel
      ? and(
          isNull(lead.contactId),
          isNull(lead.conversationId),
          eq(lead.visitorId, subject.visitorId),
          eq(lead.source, channel),
        )
      : undefined;
  return and(
    eq(lead.workspaceId, workspaceId),
    or(
      eq(lead.contactId, subject.id),
      inArray(lead.conversationId, conversationIds),
      sameVisitor,
    ),
  );
}

export interface ChatContact {
  conversationId: string;
  workspaceId: string;
  /** Null: nobody known. */
  contactId: string | null;
}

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
 * contact first, so the other order can deadlock with it. With `skipLocked`
 * a contact held by an erase or a merge is not waited for, and its
 * conversations are left out of the result.
 */
export async function lockChatContacts(
  tx: AuditTx,
  scope: SQL,
  options: { skipLocked?: boolean } = {},
): Promise<ChatContact[]> {
  const owners = await readChatContacts(tx, scope);
  const chats = chatContacts(tx, scope).as("chats");
  const locked = await tx
    .select({ id: contact.id })
    .from(contact)
    .where(inArray(contact.id, tx.select({ id: chats.contactId }).from(chats)))
    .orderBy(asc(contact.id))
    .for("key share", options.skipLocked ? { skipLocked: true } : {});
  const lockedIds = new Set(locked.map((row) => row.id));
  return owners.filter(
    ({ contactId }) => contactId === null || lockedIds.has(contactId),
  );
}

/**
 * Locks a chat to write to it, its contact first (issue #1118). The one lock
 * order is contact, chat, lead: a merge and an erase lock the contact, then
 * its chats, so a transaction that locks the chat and then its contact (a
 * foreign key to it is enough) deadlocks with them. Call it before the
 * transaction writes anything about the chat; a second call is harmless.
 *
 * Waits for a running merge, then follows the chat to the kept contact. The
 * share lock on the contact lets its other chats go on.
 *
 * `beforeUnlinked` runs before a chat with no contact is locked, for a caller
 * about to link it to a contact others can see: lock that contact there. It
 * is undone and repeated when the chat got a contact meanwhile.
 *
 * Returns whose chat it is, or null when the workspace has no such chat.
 */
export async function lockChatAfterContact(
  tx: AuditTx,
  input: { workspaceId: string; conversationId: string },
  beforeUnlinked?: (tx: AuditTx) => Promise<void>,
): Promise<{ contactId: string | null } | null> {
  const { workspaceId, conversationId } = input;
  const chat = (executor: AuditTx) =>
    executor
      .select({ contactId: conversation.contactId })
      .from(conversation)
      .where(
        and(
          eq(conversation.id, conversationId),
          eq(conversation.workspaceId, workspaceId),
        ),
      )
      .limit(1);

  // Ends: a chat is linked once, and moves only when its contact is merged
  // away or erased, which nobody can do while the contact is locked here.
  for (;;) {
    const [seen] = await chat(tx);
    if (!seen) return null;

    if (seen.contactId) {
      const [locked] = await tx
        .select({ id: contact.id })
        .from(contact)
        .where(
          and(
            eq(contact.id, seen.contactId),
            eq(contact.workspaceId, workspaceId),
          ),
        )
        .for("key share");
      // Merged or erased while this waited: read whose chat it is now.
      if (!locked) continue;
      const [row] = await chat(tx).for("update");
      return row ?? null;
    }

    const contactChanged = new Error("The chat got a contact meanwhile");
    try {
      // A savepoint: rolling back to it gives the chat's lock back.
      return await tx.transaction(async (savepoint) => {
        await beforeUnlinked?.(savepoint);
        const [row] = await chat(savepoint).for("update");
        if (!row || row.contactId) throw contactChanged;
        return row;
      });
    } catch (error) {
      if (error !== contactChanged) throw error;
    }
  }
}

export async function readChatContacts(
  tx: AuditTx,
  scope: SQL,
): Promise<ChatContact[]> {
  return chatContacts(tx, scope);
}

/**
 * Writes the contact on everything that outlives these conversations, right
 * before they are deleted in the same transaction. A conversation of no
 * known contact leaves nothing to write. Reads only their workspaces' rows.
 */
export async function keepContactLinks(
  tx: AuditTx,
  owners: readonly ChatContact[],
): Promise<void> {
  const known = owners.filter(({ contactId }) => contactId !== null);
  if (known.length === 0) return;
  // One parameter, however many chats an agent had.
  const chats = sql`jsonb_to_recordset(${JSON.stringify(known)}::jsonb) as chats("conversationId" text, "workspaceId" text, "contactId" text)`;
  const chatId = sql`chats."conversationId"`;
  const chatWorkspace = sql`chats."workspaceId"`;
  const chatContact = sql`chats."contactId"`;
  const inWorkspaces = (column: AnyColumn) =>
    and(
      inArray(column, [...new Set(known.map((chat) => chat.workspaceId))]),
      eq(column, chatWorkspace),
    );

  await tx
    .update(conversation)
    .set({ contactId: chatContact })
    .from(chats)
    .where(
      and(
        eq(conversation.parentConversationId, chatId),
        inWorkspaces(conversation.workspaceId),
        isNull(conversation.contactId),
      ),
    );
  await tx
    .update(lead)
    .set({ contactId: chatContact })
    .from(chats)
    .where(
      and(
        eq(lead.conversationId, chatId),
        inWorkspaces(lead.workspaceId),
        isNull(lead.contactId),
      ),
    );
  // A notification points at the chat, or at a lead or booking made in it
  // (unless that one is another contact's).
  for (const about of [lead, appointmentRequest] as const) {
    await tx
      .update(notification)
      .set({ contactId: chatContact })
      .from(chats)
      .innerJoin(
        about,
        and(
          eq(about.conversationId, chatId),
          eq(about.workspaceId, chatWorkspace),
          or(isNull(about.contactId), eq(about.contactId, chatContact)),
        ),
      )
      .where(
        and(
          eq(notification.resourceRef, about.id),
          inWorkspaces(notification.workspaceId),
        ),
      );
  }
  await tx
    .update(notification)
    .set({ contactId: chatContact })
    .from(chats)
    .where(
      and(
        eq(notification.resourceRef, chatId),
        inWorkspaces(notification.workspaceId),
      ),
    );
  await tx
    .update(toolInvocation)
    .set({ contactId: chatContact })
    .from(chats)
    .where(
      and(
        eq(toolInvocation.conversationId, chatId),
        inWorkspaces(toolInvocation.workspaceId),
      ),
    );
  await tx
    .update(outboxEvent)
    .set({ contactId: chatContact })
    .from(chats)
    .where(
      and(
        inWorkspaces(outboxEvent.workspaceId),
        eq(
          sql`${webhookData(sql`${outboxEvent.body}`)} ->> 'conversationId'`,
          chatId,
        ),
      ),
    );
  await tx
    .update(unresolvedInquiry)
    .set({ contactId: chatContact })
    .from(chats)
    .where(
      and(
        eq(unresolvedInquiry.lastConversationId, chatId),
        inWorkspaces(unresolvedInquiry.workspaceId),
      ),
    );
}
