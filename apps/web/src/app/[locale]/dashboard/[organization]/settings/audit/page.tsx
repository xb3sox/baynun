import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { notFound, redirect } from "next/navigation";

import { DEFAULT_TIME_ZONE } from "@workspace/shared/constants";

import { pathsConfig } from "~/config/paths";
import { firstPaint } from "~/lib/api/first-paint";
import { api } from "~/lib/api/server";
import { getOrganization } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import {
  canAccessNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { ActivityLog } from "~/modules/organization/activity/activity-log";
import { getSettingsAccess } from "~/modules/organization/lib/settings-access";
import { TwoFactorBlockNotice } from "~/modules/organization/settings/edit-two-factor-policy";

export const generateMetadata = getMetadata({
  title: "common:auditLog",
  description: "organization:st.auditDescription",
});

/** Settings → Audit log (#1076): read-only, for owners and admins. */
export default async function AuditLogPage({
  params,
}: {
  params: Promise<{ organization: string }>;
}) {
  const { organization } = await params;
  const activeOrganization = await getOrganization({ slug: organization });

  if (!activeOrganization) {
    return notFound();
  }

  const [{ role, isBlocked, queryClient }, zone, { t }] = await Promise.all([
    getSettingsAccess(activeOrganization.id),
    firstPaint(
      api.organizations[":id"]["time-zone"].$get({
        param: { id: activeOrganization.id },
      }),
    ),
    getTranslation({ ns: ["organization", "common"] }),
  ]);
  if (!canAccessNav("audit", toNavRole(role))) {
    return redirect(pathsConfig.dashboard.organization(organization).index);
  }

  return (
    <>
      <SettingsHeading
        title={t("common:auditLog")}
        description={t("st.auditDescription")}
      />
      {isBlocked ? (
        <HydrationBoundary state={dehydrate(queryClient)}>
          <TwoFactorBlockNotice organizationId={activeOrganization.id} />
        </HydrationBoundary>
      ) : (
        <ActivityLog
          organizationId={activeOrganization.id}
          timeZone={zone?.timeZone ?? DEFAULT_TIME_ZONE}
        />
      )}
    </>
  );
}
