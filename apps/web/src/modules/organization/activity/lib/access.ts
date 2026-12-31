import { toMemberRole } from "@workspace/auth";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";

/** The audit log has its own page in the settings list (#1076). */
export const activityPath = (slug: string) =>
  pathsConfig.dashboard.organization(slug).settings.audit;

/** Owners and admins, as the audit API checks it. */
export const canReadActivity = (role: string | null | undefined): boolean =>
  authClient.organization.checkRolePermission({
    permissions: { audit: ["read"] },
    role: toMemberRole(role),
  });
