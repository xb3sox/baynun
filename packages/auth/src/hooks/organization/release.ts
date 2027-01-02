/**
 * The open chats of a person who is no longer in a workspace (removed, left,
 * account deleted) go back to its team. The inbox lives in `@workspace/api`,
 * which depends on this package, so the API registers the releaser at startup
 * (as for the workspace eraser, `erase.ts`).
 */
import { and, eq, ne } from "@workspace/db";
import { conversation } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

export interface ChatRelease {
  workspaceId: string;
  /** Who is gone. */
  userId: string;
  conversationIds: string[];
}

export type ChatReleaser = (release: ChatRelease) => Promise<void>;

let chatReleaser: ChatReleaser | null = null;

export const registerChatReleaser = (releaser: ChatReleaser) => {
  chatReleaser = releaser;
};

/** The person's chats that are not resolved, in every workspace or in one. */
export const findOpenChats = async (userId: string, workspaceId?: string) =>
  db
    .select({ id: conversation.id, workspaceId: conversation.workspaceId })
    .from(conversation)
    .where(
      and(
        eq(conversation.assignedUserId, userId),
        ne(conversation.status, "closed"),
        workspaceId ? eq(conversation.workspaceId, workspaceId) : undefined,
      ),
    );

/** The person is already gone: a failure is logged, never answered. */
export const releaseChats = async (
  { workspaceId, userId }: Pick<ChatRelease, "workspaceId" | "userId">,
  /** Read before an account is deleted: after it, they name nobody. */
  known?: { id: string; workspaceId: string }[],
) => {
  try {
    const chats = known ?? (await findOpenChats(userId, workspaceId));
    const conversationIds = chats
      .filter((chat) => chat.workspaceId === workspaceId)
      .map(({ id }) => id);
    if (conversationIds.length === 0) return;
    if (!chatReleaser) throw new Error("No chat releaser is registered");
    await chatReleaser({ workspaceId, userId, conversationIds });
  } catch (error) {
    logger.error(
      `[inbox] chats of a former member of ${workspaceId} were not released: ${String(error)}`,
    );
  }
};
