import { notFound } from "next/navigation";

import { getOrganization } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { DataPrivacySettings } from "~/modules/organization/settings/data";

export const generateMetadata = getMetadata({
  title: "common:dataPrivacy",
  description: "organization:privacy.header.description",
});

/**
 * Settings → Data & privacy (issue #76). Every member may open it (the
 * retention window is readable by any member); the cards disable what only
 * the owner may do.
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
      <DataPrivacySettings
        organizationId={activeOrganization.id}
        organizationSlug={activeOrganization.slug}
      />
    </>
  );
}
