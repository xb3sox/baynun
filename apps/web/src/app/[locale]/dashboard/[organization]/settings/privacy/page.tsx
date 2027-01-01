import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { firstPaint } from "~/lib/api/first-paint";
import { api } from "~/lib/api/server";
import { getOrganization } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { SettingsForm } from "~/modules/common/layout/dashboard/settings-card";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { SegmentLoading } from "~/modules/common/states/segment-loading";
import {
  activityPath,
  canReadActivity,
} from "~/modules/organization/activity/lib/access";
import { privacy } from "~/modules/organization/lib/privacy";
import { getSettingsAccess } from "~/modules/organization/lib/settings-access";
import { DataPrivacySettings } from "~/modules/organization/settings/data";
import { TwoFactorBlockNotice } from "~/modules/organization/settings/edit-two-factor-policy";

export const generateMetadata = getMetadata({
  title: "common:dataPrivacy",
  description: "organization:privacy.header.description",
});

/**
 * Settings → Data & privacy (issue #76). Every member may open it (the
 * retention window is readable by any member); who may not change a section
 * reads its value and who can.
 */
export default async function DataPrivacyPage({
  params,
}: {
  params: Promise<{ organization: string }>;
}) {
  const { organization } = await params;
  const activeOrganization = await getOrganization({ slug: organization });
  const { t } = await getTranslation({ ns: "organization" });

  if (!activeOrganization) {
    return notFound();
  }

  return (
    <>
      <SettingsHeading
        title={t("privacy.header.title")}
        description={t("privacy.header.description")}
      />
      <SettingsForm>
        <Suspense fallback={<SegmentLoading shape="settings" />}>
          <PrivacySections
            organizationId={activeOrganization.id}
            organizationSlug={activeOrganization.slug}
          />
        </Suspense>
      </SettingsForm>
    </>
  );
}

/**
 * Reads the role and the retention window on the server, so the first paint
 * shows what this member may do. A failed read seeds nothing and the browser
 * asks again.
 */
async function PrivacySections({
  organizationId,
  organizationSlug,
}: {
  organizationId: string;
  organizationSlug: string;
}) {
  const [{ role, queryClient }, retention] = await Promise.all([
    getSettingsAccess(organizationId),
    firstPaint(
      api.organizations[":id"].privacy.retention.$get({
        param: { id: organizationId },
      }),
    ),
  ]);
  if (retention) {
    queryClient.setQueryData(
      privacy.queries.retention(organizationId).queryKey,
      retention,
    );
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <TwoFactorBlockNotice organizationId={organizationId} />
      <DataPrivacySettings
        organizationId={organizationId}
        organizationSlug={organizationSlug}
        role={role}
        activityHref={
          canReadActivity(role) ? activityPath(organizationSlug) : undefined
        }
      />
    </HydrationBoundary>
  );
}
