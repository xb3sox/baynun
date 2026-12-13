/**
 * Thread reads for merged conversations and child tickets (issue #518).
 * A merge never moves a message: every message stays on its own conversation
 * (and so on its own channel); the target's thread reads them all.
 */
import { and, asc, eq, or } from "@workspace/db";
import { conversation } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { enrichConversationMessages } from "../chat/service";

import type { AuditTx } from "../audit/service";
import type { message } from "@workspace/db/schema";

/** Upper bound of linked rows listed in the thread view. */
const LINKS_LIMIT = 100;

/**
 * The conversation and every conversation merged into it, in this
 * workspace. Merges are kept one level deep, so no recursion is needed.
 */
export async function threadConversationIds(
  executor: AuditTx | typeof db,
  workspaceId: string,
  conversationId: string,
): Promise<string[]> {
  const rows = await executor
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        or(
          eq(conversation.id, conversationId),
          eq(conversation.mergedIntoId, conversationId),
        ),
      ),
    );
  const ids = rows.map((row) => row.id).filter((id) => id !== conversationId);
  return [conversationId, ...ids];
}

/**
 * The whole thread a conversation shows in: its own, or that of the
 * conversation it was merged into. Staff sends are checked for a reply
 * collision (#517) against all of it, since that is what staff see.
 */
export async function mergedThreadIds(
  executor: AuditTx | typeof db,
  workspaceId: string,
  conversationId: string,
): Promise<string[]> {
  const [row] = await executor
    .select({ mergedIntoId: conversation.mergedIntoId })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  return threadConversationIds(
    executor,
    workspaceId,
    row?.mergedIntoId ?? conversationId,
  );
}

/**
 * Citations and attachments per message, each read with the message's own
 * conversation, so a merged conversation's files still show.
 */
export async function enrichThreadMessages(
  msgs: (typeof message.$inferSelect)[],
  workspaceId: string,
) {
  const conversationIds = [...new Set(msgs.map((m) => m.conversationId))];
  const groups = await Promise.all(
    conversationIds.map((conversationId) =>
      enrichConversationMessages(
        msgs.filter((m) => m.conversationId === conversationId),
        { conversationId, workspaceId },
      ),
    ),
  );
  const byId = new Map(groups.flat().map((m) => [m.id, m]));
  return msgs.flatMap((m) => {
    const enriched = byId.get(m.id);
    return enriched ? [enriched] : [];
  });
}

/** Child tickets of a conversation and the conversations merged into it. */
export async function ticketLinks(workspaceId: string, conversationId: string) {
  const [children, mergedFrom] = await Promise.all([
    db
      .select({
        id: conversation.id,
        title: conversation.title,
        status: conversation.status,
        assignedUserId: conversation.assignedUserId,
        createdAt: conversation.createdAt,
      })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          eq(conversation.parentConversationId, conversationId),
        ),
      )
      .orderBy(asc(conversation.createdAt), asc(conversation.id))
      .limit(LINKS_LIMIT),
    db
      .select({
        id: conversation.id,
        channel: conversation.channel,
        title: conversation.title,
        createdAt: conversation.createdAt,
        mergedAt: conversation.mergedAt,
      })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          eq(conversation.mergedIntoId, conversationId),
        ),
      )
      .orderBy(asc(conversation.createdAt), asc(conversation.id))
      .limit(LINKS_LIMIT),
  ]);
  return { children, mergedFrom };
}
