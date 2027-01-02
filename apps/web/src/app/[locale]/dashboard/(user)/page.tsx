import { redirect } from "next/navigation";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { UserOrganizationInvitationsBanner } from "~/modules/organization/invitations/user/user-organization-invitations";
import {
  CreateWorkspaceButton,
  OrganizationPicker,
} from "~/modules/organization/organization-picker";
import { belongsInSetup } from "~/modules/setup/landing";
import { getLandingFacts } from "~/modules/setup/landing-facts";

export const generateMetadata = getMetadata({
  title: "common:home",
  description: "dashboard:user.home.description",
});

export default async function UserPage() {
  // Nobody new meets an empty list.
  if (belongsInSetup(await getLandingFacts())) {
    return redirect(pathsConfig.setup.index);
  }
  const { t } = await getTranslation({ ns: "dashboard" });

  return (
    <div className="flex w-full max-w-180 flex-col gap-6">
      <PageHeader
        title={t("user.home.heading")}
        actions={<CreateWorkspaceButton />}
      />
      <UserOrganizationInvitationsBanner />
      <OrganizationPicker />
    </div>
  );
}
