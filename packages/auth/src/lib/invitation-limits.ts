import { and, count, eq, gt } from "@workspace/db";
import { invitation, member } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { InvitationStatus, MemberRole } from "../types";
import { isInviteOnlySignup } from "./invite-only";
import { getOrganizationMembershipLimit } from "./server";

/** Workspaces one account may own while sign-up is invite-only (#1030). */
const INVITE_ONLY_MAX_WORKSPACES = 3;

const countMembers = async (organizationId: string) => {
  const [row] = await db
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

/**
 * Whether more invitations are open than the plan has places. Checked again
 * once one is stored.
 */
export const isOverInvitationLimit = async (organizationId: string) => {
  const [limit, [open]] = await Promise.all([
    getInvitationLimit(organizationId),
    db
      .select({ n: count() })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, organizationId),
          eq(invitation.status, InvitationStatus.PENDING),
          gt(invitation.expiresAt, new Date()),
        ),
      ),
  ]);
  return (open?.n ?? 0) > limit;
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
