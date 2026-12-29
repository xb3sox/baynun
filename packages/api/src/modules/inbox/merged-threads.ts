/**
 * Which conversations one thread is made of after merges (issue #518). Free
 * of the chat stack: the worker's email outbox loads this file.
 */
import { and, eq, or } from "@workspace/db";
import { conversation } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import type { AuditTx } from "../audit/service";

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
