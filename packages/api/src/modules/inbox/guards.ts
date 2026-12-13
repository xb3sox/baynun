/**
 * Inbox write guards shared by the staff routes (`service.ts`) and inbox
 * automation (rules in the worker, macros): kept apart from `service.ts` so
 * the worker bundle does not pull in the chat service.
 */
import { and, eq, sql } from "@workspace/db";
import { label, member, team, user } from "@workspace/db/schema";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import type { AuditTx } from "../audit/service";
import type { HandoffEvent } from "../escalation/handoff";
import type { conversation } from "@workspace/db/schema";

type ConversationRow = typeof conversation.$inferSelect;

function notFound(what: string): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: `${what} not found`,
  });
}

/**
 * `escalated` belongs to the external provider (Chatwoot): its thread stays
 * open there, so the built-in inbox may not resume or resolve it locally.
 */
export const INBOX_ONLY_FROM: Partial<
  Record<HandoffEvent, readonly ConversationRow["status"][]>
> = {
  resume_ai: ["waiting", "human_handling"],
  close: ["active", "waiting", "human_handling"],
};

/** Statuses whose unassigned conversations a team change auto-assigns. */
export const ROUTABLE_STATUSES = new Set<ConversationRow["status"]>([
  "waiting",
  "human_handling",
]);

/**
 * Channels whose visitor reads stored messages directly (the widget/hosted
 * message read returns `human` rows). Others need an outbound sender: their
 * replies are stored `pending` (WhatsApp queues a send job; Telegram pushes
 * after the transaction, see `pushChannelReply`; email has no sender yet).
 */
export const STORED_READ_CHANNELS = new Set<ConversationRow["channel"]>([
  "widget",
  "hosted",
  "playground",
]);

/**
 * The assignee must be a verified member of this workspace. The member row is
 * share-locked so a concurrent removal waits until the assignment commits.
 */
export async function assertAssignableMember(
  tx: AuditTx,
  workspaceId: string,
  userId: string,
) {
  const [row] = await tx
    .select({ id: member.id })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.userId, userId),
        eq(user.emailVerified, true),
        sql`coalesce(${user.isAnonymous}, false) = false`,
        sql`coalesce(${user.banned}, false) = false`,
      ),
    )
    .limit(1)
    .for("share");
  if (!row) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "inbox.invalid_assignee",
      message: "Assignee must be a verified member of this workspace",
    });
  }
}

/** Key-share locks the team so a concurrent removal waits for this change. */
export async function assertTeam(
  tx: AuditTx,
  workspaceId: string,
  teamId: string,
) {
  const [found] = await tx
    .select({ id: team.id })
    .from(team)
    .where(and(eq(team.id, teamId), eq(team.organizationId, workspaceId)))
    .limit(1)
    .for("key share");
  if (!found) throw notFound("Team");
}

/** Share-locks the label so a concurrent delete waits for this change. */
export async function assertLabel(
  tx: AuditTx,
  workspaceId: string,
  labelId: string,
) {
  const [found] = await tx
    .select({ id: label.id })
    .from(label)
    .where(and(eq(label.id, labelId), eq(label.workspaceId, workspaceId)))
    .limit(1)
    .for("share");
  if (!found) throw notFound("Label");
}
