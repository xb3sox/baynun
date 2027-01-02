import { cache } from "react";

import { isBlockedByTwoFactorPolicy } from "@workspace/auth";

import { firstPaint } from "~/lib/api/first-paint";
import { api } from "~/lib/api/server";
import { getMemberByUserId, getSession } from "~/lib/auth/server";
import { createQueryClient } from "~/lib/query/utils";

import { organization } from "./api";

/**
 * Who is looking at a settings page, read on the server so its first paint
 * already shows what they may do. `queryClient` holds the two-factor policy
 * for `TwoFactorBlockNotice`; a failed read seeds nothing and the browser asks.
 */
export const getSettingsAccess = cache(async (organizationId: string) => {
  const session = await getSession();
  const [member, policy] = await Promise.all([
    getMemberByUserId({ organizationId, userId: session?.user?.id ?? "" }),
    firstPaint(
      api.organizations[":id"]["two-factor-policy"].$get({
        param: { id: organizationId },
      }),
    ),
  ]);
  const queryClient = createQueryClient();
  if (policy) {
    queryClient.setQueryData(
      organization.queries.twoFactorPolicy(organizationId).queryKey,
      policy,
    );
  }
  return {
    queryClient,
    role: member?.role,
    /** The API refuses this owner or admin until they turn on two-factor. */
    isBlocked:
      !!member &&
      !!policy &&
      isBlockedByTwoFactorPolicy({
        required: policy.requireTwoFactor,
        role: member.role,
        twoFactorEnabled: session?.user.twoFactorEnabled,
      }),
  };
});
