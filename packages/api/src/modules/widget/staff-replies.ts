/**
 * Whether the visitor has seen the team's replies (issue #1025). A staff
 * reply on the widget or hosted chat is stored `sent` and becomes `read` when
 * the visitor's own chat loads it. Callers pass a conversation the visitor
 * token was already checked for.
 */
import { and, eq, sql } from "@workspace/db";
import { message } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

/** Not an appointment notice sent by email: that has its own delivery state. */
const unseenStaffReply = (conversationId: string) =>
  and(
    eq(message.conversationId, conversationId),
    eq(message.senderType, "human"),
    eq(message.deliveryStatus, "sent"),
    sql`coalesce(${message.metadata} -> 'appointmentNotice' ->> 'channel', 'widget') = 'widget'`,
  );

/** Replies after the visitor's last message: writing shows they saw the rest. */
export async function countUnseenStaffReplies(
  conversationId: string,
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(message)
    .where(
      and(
        unseenStaffReply(conversationId),
        sql`not exists (select 1 from message v where v.conversation_id = ${conversationId} and v.sender_type = 'visitor' and (v.created_at, v.id) > (${message.createdAt}, ${message.id}))`,
      ),
    );
  return row?.count ?? 0;
}

/** Marks the replies up to `throughMessageId`, so a newer one stays unseen. */
export async function markStaffRepliesSeen(
  conversationId: string,
  throughMessageId: string,
): Promise<void> {
  await db
    .update(message)
    .set({ deliveryStatus: "read" })
    .where(
      and(
        unseenStaffReply(conversationId),
        sql`(${message.createdAt}, ${message.id}) <= (select c.created_at, c.id from message c where c.id = ${throughMessageId} and c.conversation_id = ${conversationId})`,
      ),
    );
}
