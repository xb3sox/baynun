import { and, count, eq, gt, inArray, sql } from "@workspace/db";
import {
  invitation,
  member,
  organization,
  session,
  team,
  teamMember,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { InvitationStatus, MemberRole } from "../types";
import { isInviteOnlySignup } from "./invite-only";
import { getOrganizationMembershipLimit } from "./server";

/** Workspaces one account may own while sign-up is invite-only (#1030). */
const INVITE_ONLY_MAX_WORKSPACES = 3;

type Executor = Pick<typeof db, "select">;

const countMembers = async (
  organizationId: string,
  executor: Executor = db,
) => {
  const [row] = await executor
    .select({ n: count() })
    .from(member)
    .where(eq(member.organizationId, organizationId));
  return row?.n ?? 0;
};

/** Open invitations a workspace may have: the plan's free member places. */
export const getInvitationLimit = async (organizationId: string) => {
  const [limit, members] = await Promise.all([
    getOrganizationMembershipLimit(organizationId),
    countMembers(organizationId),
  ]);
  return Math.max(0, limit - members);
};

/** One at a time per workspace; the lock still lets rows refer to it. */
const lockWorkspace = (executor: Executor, organizationId: string) =>
  executor
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .for("no key update");

/**
 * Cancels a stored invitation when members and open invitations no longer fit
 * the plan. True when it did.
 */
export const cancelInvitationOverLimit = async ({
  id,
  organizationId,
}: {
  id: string;
  organizationId: string;
}) => {
  const limit = await getOrganizationMembershipLimit(organizationId);
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, organizationId);
    const members = await countMembers(organizationId, tx);
    const [open] = await tx
      .select({ n: count() })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, organizationId),
          eq(invitation.status, InvitationStatus.PENDING),
          gt(invitation.expiresAt, new Date()),
        ),
      );
    if (members + (open?.n ?? 0) <= limit) return false;
    await tx
      .update(invitation)
      .set({ status: InvitationStatus.CANCELED })
      .where(eq(invitation.id, id));
    return true;
  });
};

/**
 * Sets each team's member count to its real number of members. Better Auth
 * adds one per accepted invitation and counts a person twice when several
 * accept at the same moment. The last accept to get here leaves it right.
 */
const recountTeams = (tx: Pick<typeof db, "update">, organizationId: string) =>
  tx
    .update(team)
    .set({
      memberCount: sql`(select count(*) from ${teamMember} where ${teamMember.teamId} = ${team.id})`,
    })
    .where(eq(team.organizationId, organizationId));

/**
 * Takes back an accepted invitation when the workspace now has more members
 * than its plan allows: the invitation is open again. True when it did.
 */
export const undoMemberOverLimit = async ({
  invitationId,
  member: { id, organizationId, userId },
}: {
  invitationId: string;
  member: { id: string; organizationId: string; userId: string };
}) => {
  const limit = await getOrganizationMembershipLimit(organizationId);
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, organizationId);
    if ((await countMembers(organizationId, tx)) <= limit) {
      await recountTeams(tx, organizationId);
      return false;
    }

    await tx.delete(member).where(eq(member.id, id));
    await tx
      .update(invitation)
      .set({ status: InvitationStatus.PENDING })
      .where(eq(invitation.id, invitationId));

    // Already a member before (their account email changed): they stay as they
    // were, teams included.
    const [earlier] = await tx
      .select({ id: member.id })
      .from(member)
      .where(
        and(
          eq(member.organizationId, organizationId),
          eq(member.userId, userId),
        ),
      )
      .limit(1);
    if (earlier) {
      await recountTeams(tx, organizationId);
      return true;
    }

    const teams = tx
      .select({ id: team.id })
      .from(team)
      .where(eq(team.organizationId, organizationId));
    await tx
      .delete(teamMember)
      .where(
        and(eq(teamMember.userId, userId), inArray(teamMember.teamId, teams)),
      );
    await recountTeams(tx, organizationId);
    await tx
      .update(session)
      .set({ activeOrganizationId: null, activeTeamId: null })
      .where(
        and(
          eq(session.userId, userId),
          eq(session.activeOrganizationId, organizationId),
        ),
      );
    return true;
  });
};

const countOwnedWorkspaces = async (userId: string) => {
  const rows = await db
    .select({ role: member.role })
    .from(member)
    .where(eq(member.userId, userId));
  return rows.filter(({ role }) => role.split(",").includes(MemberRole.OWNER))
    .length;
};

/** Better Auth's `organizationLimit`: true refuses one more workspace. */
export const hasReachedWorkspaceLimit = async (userId: string) =>
  isInviteOnlySignup() &&
  (await countOwnedWorkspaces(userId)) >= INVITE_ONLY_MAX_WORKSPACES;

/** Checked again once a workspace is stored. */
export const isOverWorkspaceLimit = async (userId: string) =>
  isInviteOnlySignup() &&
  (await countOwnedWorkspaces(userId)) > INVITE_ONLY_MAX_WORKSPACES;
