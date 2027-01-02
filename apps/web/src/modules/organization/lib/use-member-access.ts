"use client";

import { authClient } from "~/lib/auth/client";

import { useActiveOrganization } from "../hooks/use-active-organization";

import type { MemberRole } from "@workspace/auth";

type Permissions = Parameters<
  typeof authClient.organization.checkRolePermission
>[0]["permissions"];

/**
 * What this member may do on a settings page. The role the server read counts
 * until the browser has its own, so nothing shows up late or goes away again.
 */
export function useMemberAccess(serverRole: MemberRole | undefined) {
  const { activeOrganization, activeMember, isMemberLoading } =
    useActiveOrganization();
  const role = isMemberLoading ? serverRole : activeMember?.role;
  return {
    organizationName: activeOrganization?.name,
    role,
    /** Nobody knows the role yet: show a shape, neither a button nor a "no". */
    isLoading: isMemberLoading && !serverRole,
    can: (permissions: Permissions) =>
      !!role &&
      authClient.organization.checkRolePermission({ permissions, role }),
  };
}

export type MemberAccess = ReturnType<typeof useMemberAccess>;
