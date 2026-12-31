import { getMemberByUserId, getSession } from "~/lib/auth/server";
import {
  canUseNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";

/**
 * Whether this person is an owner or admin: only they may create agents and
 * teams, so only they see the buttons. The API checks it again.
 */
export async function isAnalyticsAdmin(organizationId: string) {
  const session = await getSession();
  const member = session
    ? await getMemberByUserId({ organizationId, userId: session.user.id })
    : null;
  return canUseNav("admin", toNavRole(member?.role));
}
