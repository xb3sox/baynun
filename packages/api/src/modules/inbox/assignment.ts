/**
 * Inbox teams auto-assignment (issue #478). A conversation in a team queue
 * with no assignee goes to the team's next member in round-robin order (the
 * one assigned longest ago in that team). Eligible members are verified
 * members of the conversation's workspace who are online (their own
 * availability toggle) and below their capacity. With nobody eligible the
 * conversation waits unassigned in the team queue.
 */
import { and, asc, eq, isNull, or, sql } from "@workspace/db";
import {
  agent,
  conversation,
  member,
  team,
  teamMember,
  user,
} from "@workspace/db/schema";

import { acquireWorkspaceAuditLock, recordAuditEvent } from "../audit/service";

import type { AuditTx } from "../audit/service";
import type { AnyColumn, SQL } from "@workspace/db";

/** Statuses that need a teammate, so they count against capacity. */
export const CAPACITY_STATUSES = ["waiting", "human_handling"] as const;

/** Open conversations assigned to `userId` in the workspace (capacity load). */
export function openConversationCount(
  workspaceId: string,
  userId: AnyColumn,
): SQL<number> {
  return sql<number>`(select count(*)::int from ${conversation}
    where ${conversation.workspaceId} = ${workspaceId}
      and ${conversation.assignedUserId} = ${userId}
      and ${conversation.status} in ('waiting', 'human_handling'))`;
}

export interface AssignmentActor {
  type: "user" | "system";
  id?: string | null;
}

/**
 * Picks the team's next eligible member and assigns them. The caller holds
 * the conversation row; the workspace audit lock is taken before reading
 * loads, so concurrent assignments (any team) see each other's result.
 * Returns the assignee, or null when nobody is eligible.
 */
export async function autoAssignInTeam(
  tx: AuditTx,
  input: {
    workspaceId: string;
    conversationId: string;
    teamId: string;
    actor: AssignmentActor;
  },
): Promise<string | null> {
  const { workspaceId, teamId } = input;
  await acquireWorkspaceAuditLock(tx, workspaceId);

  const [next] = await tx
    .select({ id: teamMember.id, userId: teamMember.userId })
    .from(teamMember)
    .innerJoin(
      team,
      and(eq(team.id, teamMember.teamId), eq(team.organizationId, workspaceId)),
    )
    .innerJoin(
      member,
      and(
        eq(member.userId, teamMember.userId),
        eq(member.organizationId, workspaceId),
      ),
    )
    .innerJoin(user, eq(user.id, teamMember.userId))
    .where(
      and(
        eq(teamMember.teamId, teamId),
        eq(member.inboxOnline, true),
        eq(user.emailVerified, true),
        sql`coalesce(${user.isAnonymous}, false) = false`,
        sql`coalesce(${user.banned}, false) = false`,
        or(
          isNull(member.maxOpenConversations),
          sql`${openConversationCount(workspaceId, teamMember.userId)} < ${member.maxOpenConversations}`,
        ),
      ),
    )
    .orderBy(
      sql`${teamMember.lastAssignedAt} asc nulls first`,
      asc(teamMember.createdAt),
      asc(teamMember.id),
    )
    .limit(1);
  if (!next) return null;

  await tx
    .update(teamMember)
    .set({ lastAssignedAt: sql`clock_timestamp()` })
    .where(eq(teamMember.id, next.id));
  await tx
    .update(conversation)
    .set({ assignedUserId: next.userId })
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    );
  await recordAuditEvent(
    {
      workspaceId,
      actorType: input.actor.type,
      actorId: input.actor.id ?? null,
      action: "conversation.auto_assign",
      resourceType: "conversation",
      resourceId: input.conversationId,
      diff: { teamId, to: next.userId },
    },
    tx,
  );
  return next.userId;
}

/**
 * AI handoff routing, inside the handoff transaction (conversation row
 * locked): the conversation joins its agent's default team unless it is
 * already in a team, then an unassigned one is auto-assigned in that team.
 */
export async function routeHandoff(
  tx: AuditTx,
  input: { workspaceId: string; conversationId: string },
): Promise<void> {
  const { workspaceId, conversationId } = input;
  const [row] = await tx
    .select({
      teamId: conversation.teamId,
      assignedUserId: conversation.assignedUserId,
      defaultTeamId: agent.defaultTeamId,
    })
    .from(conversation)
    .innerJoin(
      agent,
      and(
        eq(agent.id, conversation.agentId),
        eq(agent.workspaceId, workspaceId),
      ),
    )
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  const teamId = row?.teamId ?? row?.defaultTeamId;
  if (!row || !teamId) return;

  if (!row.teamId) {
    await tx
      .update(conversation)
      .set({ teamId })
      .where(
        and(
          eq(conversation.id, conversationId),
          eq(conversation.workspaceId, workspaceId),
        ),
      );
    await recordAuditEvent(
      {
        workspaceId,
        actorType: "system",
        action: "conversation.team",
        resourceType: "conversation",
        resourceId: conversationId,
        diff: { from: null, to: teamId, reason: "agent_default_team" },
      },
      tx,
    );
  }
  if (row.assignedUserId) return;
  await autoAssignInTeam(tx, {
    workspaceId,
    conversationId,
    teamId,
    actor: { type: "system" },
  });
}
