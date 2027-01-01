import { getAllRolesAtOrBelow, MemberRole } from "@workspace/auth";

interface MemberActionsInput {
  /** The role of the person looking at the list. */
  readonly viewerRole: MemberRole | undefined;
  /** What that role may do at all. */
  readonly canUpdate: boolean;
  readonly canDelete: boolean;
  readonly member: { readonly role: MemberRole };
  readonly isMe: boolean;
  /** Another owner stays when this one goes. */
  readonly hasOtherOwner: boolean;
}

/**
 * What one person may do to another in the members list: only to roles at or
 * below their own, and the last owner cannot step down or leave. The API
 * checks the same.
 */
export function memberActions({
  viewerRole,
  canUpdate,
  canDelete,
  member,
  isMe,
  hasOtherOwner,
}: MemberActionsInput): { canChangeRole: boolean; canRemove: boolean } {
  const isInReach =
    !!viewerRole &&
    getAllRolesAtOrBelow(viewerRole).includes(member.role) &&
    (!isMe || member.role !== MemberRole.OWNER || hasOtherOwner);
  return {
    canChangeRole: isInReach && canUpdate,
    canRemove: isInReach && canDelete,
  };
}
