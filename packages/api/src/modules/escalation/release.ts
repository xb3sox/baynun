/**
 * Gives the open chats of a person who left the workspace back to its team:
 * nobody is assigned any more, and one they were handling waits for a person
 * again. Each chat has its own transaction that locks the chat before the
 * audit chain, as every other inbox write does.
 */
import { and, eq } from "@workspace/db";
import { conversation } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { recordAuditEvent } from "../audit/service";
import { alertHandoff } from "../inbox/alerts";
import { routeHandoff } from "../inbox/assignment";
import { transitionConversation } from "./handoff";

import type { ChatReleaser } from "@workspace/auth/server";

/** Why such a chat waits again; the inbox says it in words. */
const LEFT_WORKSPACE_REASON = "left_workspace";

const releaseChat = (
  workspaceId: string,
  userId: string,
  conversationId: string,
) =>
  db.transaction(async (tx) => {
    const isChat = and(
      eq(conversation.id, conversationId),
      eq(conversation.workspaceId, workspaceId),
    );
    const [row] = await tx
      .select({
        status: conversation.status,
        assignedUserId: conversation.assignedUserId,
      })
      .from(conversation)
      .where(isChat)
      .limit(1)
      .for("update");
    if (!row || row.status === "closed") return;
    // A teammate took it meanwhile. A deleted account leaves it empty.
    if (row.assignedUserId && row.assignedUserId !== userId) return;

    await tx
      .update(conversation)
      .set({
        assignedUserId: null,
        // One still waiting keeps the customer's own reason.
        ...(row.status === "human_handling"
          ? { escalationReason: LEFT_WORKSPACE_REASON }
          : {}),
      })
      .where(isChat);
    await recordAuditEvent(
      {
        workspaceId,
        actorType: "system",
        action: "conversation.unassign",
        resourceType: "conversation",
        resourceId: conversationId,
        diff: { from: userId, to: null, reason: LEFT_WORKSPACE_REASON },
      },
      tx,
    );
    if (row.status === "human_handling") {
      await transitionConversation(
        {
          workspaceId,
          conversationId,
          event: "release",
          actor: { type: "system" },
        },
        tx,
      );
    } else if (row.status === "waiting") {
      await routeHandoff(tx, { workspaceId, conversationId });
      await alertHandoff(tx, { workspaceId, conversationId });
    }
  });

/** One chat that fails does not keep the others. */
export const releaseMemberChats: ChatReleaser = async ({
  workspaceId,
  userId,
  conversationIds,
}) => {
  for (const conversationId of conversationIds) {
    try {
      await releaseChat(workspaceId, userId, conversationId);
    } catch (error) {
      logger.error(
        { workspaceId, conversationId, error: String(error) },
        "A former member's chat was not released",
      );
    }
  }
};
