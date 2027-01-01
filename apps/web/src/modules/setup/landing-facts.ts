import { headers } from "next/headers";

import { hasAdminPermission, InvitationStatus } from "@workspace/auth";
import { auth } from "@workspace/auth/server";

import { firstPaint } from "~/lib/api/first-paint";
import { api } from "~/lib/api/server";
import { getMemberByUserId, getSession } from "~/lib/auth/server";
import {
  canUseNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";

import type { LandingFacts } from "./landing";

/** Everything `landing` decides on. Whatever fails to load is `null`. */
export async function getLandingFacts(): Promise<LandingFacts> {
  const session = await getSession();
  if (!session?.user) {
    return {
      user: null,
      isImpersonated: false,
      workspaces: null,
      hasInvitation: null,
      onlyWorkspace: null,
    };
  }

  const { user } = session;
  const request = { headers: await headers() };
  const [workspaces, hasInvitation] = await Promise.all([
    auth.api.listOrganizations(request).catch(() => null),
    // Refused until the email is confirmed.
    user.emailVerified
      ? auth.api
          .listUserInvitations(request)
          .then((invitations) => invitations.some(isOpen))
          .catch(() => null)
      : null,
  ]);
  const only = workspaces?.length === 1 ? workspaces[0] : undefined;

  return {
    user: {
      isGuest: !!user.isAnonymous,
      isEmailVerified: user.emailVerified,
      isPlatformStaff: hasAdminPermission(user),
    },
    isImpersonated: !!session.session.impersonatedBy,
    workspaces,
    hasInvitation,
    onlyWorkspace: only ? await getAgentFacts(only.id, user.id) : null,
  };
}

async function getAgentFacts(organizationId: string, userId: string) {
  const [list, member] = await Promise.all([
    firstPaint(
      api.organizations[":id"].agents.$get({
        param: { id: organizationId },
        query: {},
      }),
    ),
    getMemberByUserId({ organizationId, userId }),
  ]);
  if (!list) return null;
  return {
    hasAgent: list.agents.length > 0,
    mayCreateAgent: canUseNav("admin", toNavRole(member?.role)),
  };
}

/** The same rule as the invitations banner on the workspace list. */
const isOpen = (invitation: { status: string; expiresAt: Date | string }) =>
  invitation.status === InvitationStatus.PENDING &&
  new Date(invitation.expiresAt).getTime() > Date.now();
