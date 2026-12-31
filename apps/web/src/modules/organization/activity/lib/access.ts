import { toMemberRole } from "@workspace/auth";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";

/** The activity log lives under Data & privacy, not in the settings list. */
export const activityPath = (slug: string) =>
  `${pathsConfig.dashboard.organization(slug).settings.privacy}/activity`;

/** Owners and admins, as the audit API checks it. */
export const canReadActivity = (role: string | null | undefined): boolean =>
  authClient.organization.checkRolePermission({
    permissions: { audit: ["read"] },
    role: toMemberRole(role),
  });
