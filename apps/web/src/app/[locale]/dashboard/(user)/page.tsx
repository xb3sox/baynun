import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { UserOrganizationInvitationsBanner } from "~/modules/organization/invitations/user/user-organization-invitations";
import { OrganizationPicker } from "~/modules/organization/organization-picker";

export const generateMetadata = getMetadata({
  title: "common:home",
  description: "dashboard:user.home.description",
});

export default async function UserPage() {
  const { t } = await getTranslation({ ns: "dashboard" });

  return (
    <>
      <PageHeader
        title={t("user.home.heading")}
        description={t("user.home.pickerDescription")}
      />
      <UserOrganizationInvitationsBanner />
      <OrganizationPicker />
    </>
  );
}
