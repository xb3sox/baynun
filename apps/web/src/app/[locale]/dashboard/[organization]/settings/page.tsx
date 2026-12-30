import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { firstPaint } from "~/lib/api/first-paint";
import { api } from "~/lib/api/server";
import {
  getMemberByUserId,
  getOrganization,
  getSession,
} from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { createQueryClient } from "~/lib/query/utils";
import { toNavRole } from "~/modules/common/layout/dashboard/nav/config";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardHeader,
  SettingsCardTitle,
  SettingsForm,
} from "~/modules/common/layout/dashboard/settings-card";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { SegmentLoading } from "~/modules/common/states/segment-loading";
import { organization as organizationApi } from "~/modules/organization/lib/api";
import { EditLogo } from "~/modules/organization/settings/edit-logo";
import { EditName } from "~/modules/organization/settings/edit-name";
import { EditTimeZone } from "~/modules/organization/settings/edit-time-zone";
import {
  EditTwoFactorPolicy,
  TwoFactorBlockNotice,
} from "~/modules/organization/settings/edit-two-factor-policy";
import { EditWeeklyReport } from "~/modules/organization/settings/edit-weekly-report";
import { WorkspaceDangerZone } from "~/modules/organization/settings/workspace-danger-zone";
import { ownerAssistant } from "~/modules/overview/lib/assistant";

export const generateMetadata = getMetadata({
  title: "organization:settings.title",
  description: "organization:settings.header.description",
});

export default async function SettingsPage({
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
        title={t("settings.header.title")}
        description={t("settings.header.description")}
      />
      <SettingsForm>
        <Suspense fallback={<SegmentLoading shape="settings" />}>
          <SettingsCards organizationId={activeOrganization.id} />
        </Suspense>
      </SettingsForm>
    </>
  );
}

/**
 * Reads the time zone, 2FA policy and weekly report settings on the server
 * (#97), so the first paint shows saved values instead of empty forms. The
 * organization itself is seeded by the workspace layout. A failed read seeds
 * nothing and the client query fetches. Members have no weekly report.
 * Its own client, not the request-shared one: the layout dehydrates that one
 * in parallel and would ship these queries as "pending" (React #418).
 */
async function SettingsCards({ organizationId }: { organizationId: string }) {
  const queryClient = createQueryClient();
  const param = { id: organizationId };
  const [{ t }, session] = await Promise.all([
    getTranslation({ ns: "organization" }),
    getSession(),
  ]);
  const member = await getMemberByUserId({
    organizationId,
    userId: session?.user?.id ?? "",
  });
  const [timeZone, twoFactorPolicy, reportSettings] = await Promise.all([
    firstPaint(api.organizations[":id"]["time-zone"].$get({ param })),
    firstPaint(api.organizations[":id"]["two-factor-policy"].$get({ param })),
    toNavRole(member?.role) === "member"
      ? null
      : firstPaint(
          api.organizations[":id"].assistant["report-settings"].$get({ param }),
        ),
  ]);
  if (timeZone) {
    queryClient.setQueryData(
      organizationApi.queries.timeZone(organizationId).queryKey,
      timeZone,
    );
  }
  if (twoFactorPolicy) {
    queryClient.setQueryData(
      organizationApi.queries.twoFactorPolicy(organizationId).queryKey,
      twoFactorPolicy,
    );
  }
  if (reportSettings) {
    queryClient.setQueryData(
      ownerAssistant.queries.reportSettings(organizationId).queryKey,
      reportSettings,
    );
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <TwoFactorBlockNotice organizationId={organizationId} />
      <SettingsCard>
        <SettingsCardHeader>
          <SettingsCardTitle>{t("settings.details.title")}</SettingsCardTitle>
        </SettingsCardHeader>
        <SettingsCardContent className="flex flex-col gap-6">
          <EditLogo organizationId={organizationId} />
          <EditName organizationId={organizationId} />
        </SettingsCardContent>
      </SettingsCard>
      <EditTimeZone organizationId={organizationId} />
      <EditTwoFactorPolicy organizationId={organizationId} />
      <EditWeeklyReport organizationId={organizationId} />
      <WorkspaceDangerZone organizationId={organizationId} />
    </HydrationBoundary>
  );
}
