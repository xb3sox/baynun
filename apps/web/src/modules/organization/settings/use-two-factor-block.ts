"use client";

import { useQuery } from "@tanstack/react-query";

import { isBlockedByTwoFactorPolicy } from "@workspace/auth";

import { authClient } from "~/lib/auth/client";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { organization } from "~/modules/organization/lib/api";

/**
 * True when the workspace asks owners and admins for two-factor and this one
 * has none (#151). The server then refuses the other settings, so they stay
 * hidden and the page says what to do instead.
 */
export function useTwoFactorBlock(organizationId: string): boolean {
  const { activeMember } = useActiveOrganization();
  const { data: session } = authClient.useSession();
  const { data } = useQuery(
    organization.queries.twoFactorPolicy(organizationId),
  );
  if (!data || !session || !activeMember) return false;
  return isBlockedByTwoFactorPolicy({
    required: data.requireTwoFactor,
    role: activeMember.role,
    twoFactorEnabled: session.user.twoFactorEnabled ?? false,
  });
}
