/**
 * Reply collision check (issue #517): two staff never answer the same
 * customer by accident.
 */
import * as z from "zod";

import { and, eq, inArray, or, sql } from "@workspace/db";
import { message } from "@workspace/db/schema";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { mergedThreadIds } from "./merged-threads";

import type { AuditTx } from "../audit/service";
import type { db } from "@workspace/db/server";

const id = z.string().trim().min(1).max(128);

/** Most AI email drafts one check names as still awaiting approval. */
export const COLLISION_MAX_PENDING_DRAFTS = 50;

/**
 * Body fields of every staff send (reply, template, email draft approval):
 * what the sender had seen when they wrote it.
 */
export const replyCollisionShape = {
  seenThroughMessageId: id.optional(),
  pendingDraftIds: z.array(id).max(COLLISION_MAX_PENDING_DRAFTS).optional(),
  acceptCollision: z.boolean().optional(),
};

/** What the replying staff member had seen when they wrote their reply. */
export interface ReplyCollisionCheck {
  /** Newest message when they opened the thread; without it nothing is checked. */
  seenThroughMessageId?: string;
  /**
   * AI email drafts that still awaited approval in what they had seen. One
   * a teammate approves since then is that teammate's reply.
   */
  pendingDraftIds?: string[];
  /** They saw the warning and send anyway. */
  acceptCollision?: boolean;
}

/**
 * A reply by anyone else stored after the message the sender had seen makes
 * the send a 409 `inbox.reply_collision` until they confirm. Replies are
 * staff (`human`) messages, including templates, and AI email drafts a
 * teammate approved: drafted after that message, or awaiting approval when
 * the sender saw them. Called under the conversation row lock every staff
 * send takes, so of two concurrent sends the second always sees the first
 * (a translated reply also checks before its model call, issue #516).
 */
export async function assertNoReplyCollision(
  tx: AuditTx | typeof db,
  input: { workspaceId: string; conversationId: string; userId: string },
  check: ReplyCollisionCheck,
) {
  const seenId = check.seenThroughMessageId;
  if (!seenId || check.acceptCollision) return;
  // A merged thread (#518) is one thread: its messages are all on screen.
  const threadIds = await mergedThreadIds(
    tx,
    input.workspaceId,
    input.conversationId,
  );
  const [seen] = await tx
    .select({ createdAt: sql<string>`${message.createdAt}::text` })
    .from(message)
    .where(
      and(eq(message.id, seenId), inArray(message.conversationId, threadIds)),
    )
    .limit(1);
  if (!seen) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Message not found",
    });
  }
  const after = sql`(${message.createdAt}, ${message.id}) > (${seen.createdAt}::timestamp, ${seenId})`;
  const pending = check.pendingDraftIds ?? [];
  const approvedBy = sql`${message.metadata} -> 'email' ->> 'approvedBy'`;
  const [later] = await tx
    .select({ id: message.id })
    .from(message)
    .where(
      and(
        inArray(message.conversationId, threadIds),
        or(
          and(
            eq(message.senderType, "human"),
            sql`${message.senderRef} is distinct from ${input.userId}`,
            after,
          ),
          and(
            eq(message.senderType, "agent"),
            sql`${approvedBy} is not null`,
            sql`${approvedBy} <> ${input.userId}`,
            sql`${message.metadata} -> 'email' ->> 'state' in ('sending', 'sent')`,
            pending.length > 0
              ? or(after, inArray(message.id, pending))
              : after,
          ),
        ),
      ),
    )
    .limit(1);
  if (later) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "inbox.reply_collision",
      message: "Someone else replied after you opened this conversation",
    });
  }
}
