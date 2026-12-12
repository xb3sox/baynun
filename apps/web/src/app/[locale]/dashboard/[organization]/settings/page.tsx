import { notFound } from "next/navigation";

import { getOrganization } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { DangerZone } from "~/modules/common/layout/dashboard/settings-card";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { DeleteOrganization } from "~/modules/organization/settings/delete-organization";
import { EditLogo } from "~/modules/organization/settings/edit-logo";
import { EditName } from "~/modules/organization/settings/edit-name";
import { EditTimeZone } from "~/modules/organization/settings/edit-time-zone";
import { EditTwoFactorPolicy } from "~/modules/organization/settings/edit-two-factor-policy";
import { EditWeeklyReport } from "~/modules/organization/settings/edit-weekly-report";
import { LeaveOrganization } from "~/modules/organization/settings/leave-organization";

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
  const { t } = await getTranslation({ ns: ["organization", "common"] });

  if (!activeOrganization) {
    return notFound();
  }

  return (
    <>
      <SettingsHeading
        title={t("settings.header.title")}
        description={t("settings.header.description")}
      />
      <EditLogo organizationId={activeOrganization.id} />
      <EditName organizationId={activeOrganization.id} />
      <EditTimeZone organizationId={activeOrganization.id} />
      <EditTwoFactorPolicy organizationId={activeOrganization.id} />
      <EditWeeklyReport organizationId={activeOrganization.id} />
      {/* One quiet danger zone, last on the page (#292). */}
      <DangerZone title={t("common:dangerZone")}>
        <LeaveOrganization organizationId={activeOrganization.id} />
        <DeleteOrganization organizationId={activeOrganization.id} />
      </DangerZone>
    </>
  );
}
