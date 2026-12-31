import { notFound, redirect } from "next/navigation";

import { pathsConfig } from "~/config/paths";
import {
  getMemberByUserId,
  getOrganization,
  getSession,
} from "~/lib/auth/server";
import {
  canAccessNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";

/**
 * The missions API is admin and above: every page of Missions sends plain
 * members home instead of rendering a page whose every request answers 403.
 */
export async function requireMissionsAccess(organization: string) {
  const [activeOrganization, session] = await Promise.all([
    getOrganization({ slug: organization }),
    getSession(),
  ]);
  if (!activeOrganization) notFound();

  const member = await getMemberByUserId({
    organizationId: activeOrganization.id,
    userId: session?.user?.id ?? "",
  });
  if (!canAccessNav("missions", toNavRole(member?.role))) {
    redirect(pathsConfig.dashboard.organization(organization).index);
  }
}
