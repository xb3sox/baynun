"use client";

import { authClient } from "~/lib/auth/client";

import { useActiveOrganization } from "./use-active-organization";

import type { MemberRole } from "@workspace/auth";

type Permissions = Parameters<
  typeof authClient.organization.checkRolePermission
>[0]["permissions"];

type ActiveMemberState = Pick<
  ReturnType<typeof useActiveOrganization>,
  "activeMember" | "isMemberLoading"
>;

interface PermissionState {
  /** The member's role is still loading: render a neutral state. */
  readonly isLoading: boolean;
  /** The member may do this (always false while loading). */
  readonly allowed: boolean;
  /** The member's role, or null while loading or when not a member. */
  readonly role: MemberRole | null;
}

/**
 * Checks an already-read member state against `permissions`. Use it to run
 * several checks from one `useActiveOrganization` call.
 */
export const checkPermission = (
  { activeMember, isMemberLoading }: ActiveMemberState,
  permissions: Permissions,
): PermissionState => {
  if (isMemberLoading) {
    return { isLoading: true, allowed: false, role: null };
  }

  const role = activeMember?.role ?? null;
  return {
    isLoading: false,
    allowed:
      !!role &&
      authClient.organization.checkRolePermission({ permissions, role }),
    role,
  };
};

/**
 * Checks the active member's role against `permissions`. While the member
 * loads, `isLoading` is true so callers never flash "missing permission".
 */
export const usePermission = (permissions: Permissions): PermissionState =>
  checkPermission(useActiveOrganization(), permissions);
