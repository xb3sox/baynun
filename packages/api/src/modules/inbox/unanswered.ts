/**
 * Whether the customer still waits for an answer (issue #1254). The agent
 * only answers new messages, so one left open when a teammate gives the
 * conversation back would be forgotten: the inbox warns the teammate.
 */
import { and, desc, inArray, sql } from "@workspace/db";
import { message } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { config } from "@workspace/i18n";

import { teammateWillReplyText } from "../escalation/notice";
import { threadConversationIds } from "./merged-threads";

/**
 * True when no reply follows the customer's last message, across the merged
 * thread. The "a teammate will reply" notice, a failed send and an email
 * draft nobody approved are not replies.
 */
export async function isLastMessageUnanswered(
  workspaceId: string,
  conversationId: string,
): Promise<boolean> {
  const [threadIds, notices] = await Promise.all([
    threadConversationIds(db, workspaceId, conversationId),
    Promise.all(config.locales.map((locale) => teammateWillReplyText(locale))),
  ]);
  const [last] = await db
    .select({ senderType: message.senderType })
    .from(message)
    .where(
      and(
        inArray(message.conversationId, threadIds),
        sql`(${message.senderType} = 'visitor' or (
          ${message.senderType} in ('agent', 'human')
          and ${message.deliveryStatus} <> 'failed'
          and ${message.metadata} -> 'email' ->> 'state' is distinct from 'draft'
          and not (${message.senderType} = 'agent' and ${inArray(message.content, notices)})
        ))`,
      ),
    )
    .orderBy(desc(message.createdAt), desc(message.id))
    .limit(1);
  return last?.senderType === "visitor";
}
