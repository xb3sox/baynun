/**
 * Reply collision baseline (issue #517): what this user had seen of the
 * thread, sent with every reply, template and email draft approval so the
 * API can warn when someone else answered since.
 */
import { emailReplyOf } from "~/modules/channels/lib/email";

import { inbox } from "./api";

import type { CollisionCheck } from "./api";
import type { InboxMessage } from "./types";

export interface ReplyBaseline {
  /** Newest message on screen. */
  seenThroughMessageId: string;
  /** AI email drafts on screen still awaiting approval. */
  pendingDraftIds: string[];
}

/** The thread as on screen; null while it has no messages. */
export function replyBaselineOf(
  messages: readonly Pick<InboxMessage, "id" | "senderType" | "metadata">[],
): ReplyBaseline | null {
  const newest = messages.at(-1);
  if (!newest) return null;
  return {
    seenThroughMessageId: newest.id,
    pendingDraftIds: messages
      .filter(
        (m) =>
          m.senderType === "agent" &&
          emailReplyOf(m.metadata)?.state === "draft",
      )
      .map((m) => m.id),
  };
}

/**
 * The open thread's messages. Fetched again on every mount: pages cached
 * from an earlier visit are shown at once, but they are not what the user
 * sees now, so they must never become the baseline.
 */
export function threadMessagesQuery(
  organizationId: string,
  conversationId: string,
) {
  return {
    ...inbox.queries.messages(organizationId, conversationId),
    refetchOnMount: "always" as const,
  };
}

/** The messages came from a fetch made after the thread opened. */
export function isBaselineReady(query: {
  isFetchedAfterMount: boolean;
  isSuccess: boolean;
}): boolean {
  return query.isFetchedAfterMount && query.isSuccess;
}

/** Body fields of a send: nothing is checked until a baseline exists. */
export function collisionFields(
  baseline: ReplyBaseline | null,
  acceptCollision = false,
): CollisionCheck {
  return {
    ...(baseline
      ? {
          seenThroughMessageId: baseline.seenThroughMessageId,
          ...(baseline.pendingDraftIds.length > 0
            ? { pendingDraftIds: baseline.pendingDraftIds }
            : {}),
        }
      : {}),
    ...(acceptCollision ? { acceptCollision } : {}),
  };
}
