/**
 * Bell alerts about a conversation that is on a person (issue #1061): it needs
 * one (every handoff), it was assigned to someone, or the customer wrote while
 * it waits for one or after a takeover.
 *
 * Who an alert is for is not stored: it follows the conversation's assignee,
 * as the "customer is waiting" email does, and shows to the whole workspace
 * while there is none (see `visibleAlerts`). Every writer holds the
 * conversation row, so one trigger writes one alert, and older alerts about
 * the conversation are marked read for the assignee: they see one at a time.
 */
import { and, desc, eq, isNull, sql } from "@workspace/db";
import {
  conversation,
  member,
  notification,
  notificationRead,
  user,
} from "@workspace/db/schema";

import type { AuditTx } from "../audit/service";
import type { SQL } from "@workspace/db";
import type { db } from "@workspace/db/server";

/** Notification titles (stored in English; the inbox translates them). */
export const CONVERSATION_ALERT_TITLES = {
  handoff: "A conversation needs a person",
  assigned: "A conversation was assigned to you",
  customerReplied: "A customer wrote in a conversation you handle",
} as const;

interface ConversationRef {
  workspaceId: string;
  conversationId: string;
}

const isConversationAlert = sql`(${notification.type} = 'escalation'
  or (${notification.type} = 'system' and ${notification.title} in
    (${CONVERSATION_ALERT_TITLES.assigned}, ${CONVERSATION_ALERT_TITLES.customerReplied})))`;

/** The assignee of the alert's conversation, while they can open it. */
const alertAssignee = sql`(select ${conversation.assignedUserId}
  from ${conversation}
  inner join ${member} on ${member.userId} = ${conversation.assignedUserId}
    and ${member.organizationId} = ${conversation.workspaceId}
  inner join ${user} on ${user.id} = ${member.userId}
    and not coalesce(${user.banned}, false)
  where ${conversation.id} = ${notification.resourceRef}
    and ${conversation.workspaceId} = ${notification.workspaceId}
  limit 1)`;

/**
 * The notifications `userId` sees: all but the conversation alerts that are
 * for someone else. With no assignee the workspace sees them, except
 * "assigned to you", which is about nobody then.
 */
export function visibleAlerts(userId: string): SQL {
  return sql`(not ${isConversationAlert} or coalesce(
    ${alertAssignee} = ${userId},
    ${notification.title} <> ${CONVERSATION_ALERT_TITLES.assigned}))`;
}

/** The conversation whose thread staff open: the merge target, if any. */
async function threadOf(tx: AuditTx, ref: ConversationRef) {
  const inWorkspace = eq(conversation.workspaceId, ref.workspaceId);
  const [row] = await tx
    .select({ mergedIntoId: conversation.mergedIntoId })
    .from(conversation)
    .where(and(eq(conversation.id, ref.conversationId), inWorkspace))
    .limit(1);
  const conversationId = row?.mergedIntoId ?? ref.conversationId;
  const [assignee] = await tx
    .select({ userId: member.userId })
    .from(conversation)
    .innerJoin(
      member,
      and(
        eq(member.userId, conversation.assignedUserId),
        eq(member.organizationId, conversation.workspaceId),
      ),
    )
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(conversation.id, conversationId),
        inWorkspace,
        sql`not coalesce(${user.banned}, false)`,
      ),
    )
    .limit(1);
  return { conversationId, assigneeId: assignee?.userId ?? null };
}

/**
 * The newest alert about the conversation that `userId` sees and has not read,
 * so an open thread knows there is something to mark read.
 */
export async function unreadConversationAlertId(
  executor: AuditTx | typeof db,
  ref: ConversationRef & { userId: string },
): Promise<string | null> {
  const [alert] = await executor
    .select({ id: notification.id })
    .from(notification)
    .leftJoin(
      notificationRead,
      and(
        eq(notificationRead.notificationId, notification.id),
        eq(notificationRead.workspaceId, ref.workspaceId),
        eq(notificationRead.userId, ref.userId),
      ),
    )
    .where(
      and(
        eq(notification.workspaceId, ref.workspaceId),
        eq(notification.resourceRef, ref.conversationId),
        isNull(notification.readAt),
        isNull(notificationRead.notificationId),
        isConversationAlert,
        visibleAlerts(ref.userId),
      ),
    )
    .orderBy(desc(notification.createdAt), desc(notification.id))
    .limit(1);
  return alert?.id ?? null;
}

/** The user has seen the conversation: its alerts are read for them. */
export async function readConversationAlerts(
  tx: AuditTx,
  ref: ConversationRef & { userId: string },
): Promise<void> {
  await tx.execute(sql`
    insert into ${notificationRead} ("notification_id", "user_id", "workspace_id")
    select ${notification.id}, ${ref.userId}, ${ref.workspaceId}
    from ${notification}
    where ${notification.workspaceId} = ${ref.workspaceId}
      and ${notification.resourceRef} = ${ref.conversationId}
      and ${notification.readAt} is null
      and ${isConversationAlert}
    on conflict do nothing`);
}

/**
 * The user answered the customer, in this conversation or the one it was
 * merged into: its alerts are read for them, so the next message alerts again.
 */
export async function clearAnsweredAlerts(
  tx: AuditTx,
  ref: ConversationRef & { userId: string },
): Promise<void> {
  const { conversationId } = await threadOf(tx, ref);
  await readConversationAlerts(tx, { ...ref, conversationId });
}

/** A handoff to staff: one alert, for the assignee it was routed to if any. */
export async function alertHandoff(
  tx: AuditTx,
  ref: ConversationRef & { reason?: string },
): Promise<void> {
  const { workspaceId } = ref;
  const { conversationId, assigneeId } = await threadOf(tx, ref);
  if (assigneeId) {
    await readConversationAlerts(tx, {
      workspaceId,
      conversationId,
      userId: assigneeId,
    });
  }
  await tx.insert(notification).values({
    workspaceId,
    type: "escalation",
    title: CONVERSATION_ALERT_TITLES.handoff,
    body: ref.reason ? `Reason: ${ref.reason}` : null,
    resourceRef: conversationId,
  });
}

/** The conversation got a new assignee; nobody is alerted of their own act. */
export async function alertAssignment(
  tx: AuditTx,
  ref: ConversationRef & { assigneeId: string; actorId?: string | null },
): Promise<void> {
  const { workspaceId, conversationId, assigneeId } = ref;
  await readConversationAlerts(tx, {
    workspaceId,
    conversationId,
    userId: assigneeId,
  });
  if (assigneeId === ref.actorId) return;
  await tx.insert(notification).values({
    workspaceId,
    type: "system",
    title: CONVERSATION_ALERT_TITLES.assigned,
    resourceRef: conversationId,
  });
}

/**
 * The customer wrote in a conversation that is on a person. It alerts the
 * assignee (with none: every member) unless they still have an unread alert
 * about it, so a burst of messages alerts once and nobody has two.
 */
export async function alertCustomerReply(
  tx: AuditTx,
  ref: ConversationRef,
): Promise<void> {
  const { workspaceId } = ref;
  const { conversationId, assigneeId } = await threadOf(tx, ref);
  const readers = await tx
    .select({
      userId: member.userId,
      hasUnread: sql<boolean>`exists (select 1 from ${notification}
        where ${notification.workspaceId} = ${workspaceId}
          and ${notification.resourceRef} = ${conversationId}
          and ${notification.readAt} is null
          and ${isConversationAlert}
          and (${member.userId} = ${assigneeId}
            or ${notification.title} <> ${CONVERSATION_ALERT_TITLES.assigned})
          and not exists (select 1 from ${notificationRead}
            where ${notificationRead.notificationId} = ${notification.id}
              and ${notificationRead.userId} = ${member.userId}))`,
    })
    .from(member)
    // The join also keeps `member.userId` qualified inside the subquery.
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, workspaceId),
        sql`not coalesce(${user.banned}, false)`,
      ),
    );
  const audience = assigneeId
    ? readers.filter((reader) => reader.userId === assigneeId)
    : readers;
  if (audience.every((reader) => reader.hasUnread)) return;
  const [alert] = await tx
    .insert(notification)
    .values({
      workspaceId,
      type: "system",
      title: CONVERSATION_ALERT_TITLES.customerReplied,
      resourceRef: conversationId,
    })
    .returning({ id: notification.id });
  if (!alert) throw new Error("Failed to store the alert");
  // Whoever has not looked yet keeps the alert they have. That includes those
  // who see the alerts only once the conversation loses its assignee.
  const alerted = readers.filter((reader) => reader.hasUnread);
  if (alerted.length === 0) return;
  await tx.insert(notificationRead).values(
    alerted.map(({ userId }) => ({
      notificationId: alert.id,
      userId,
      workspaceId,
    })),
  );
}
