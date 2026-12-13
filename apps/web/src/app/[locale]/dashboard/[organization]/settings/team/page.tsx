import { notFound } from "next/navigation";

import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";

import { getOrganization } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { InvitationsDataTable } from "~/modules/organization/invitations/data-table/invitations-data-table";
import { MembersDataTable } from "~/modules/organization/members/data-table/members-data-table";
import { InviteMember } from "~/modules/organization/members/invite-member";
import { TeamsPanel } from "~/modules/organization/teams/teams-panel";

export const generateMetadata = getMetadata({
  title: "common:team",
  description: "organization:members.header.description",
});

export default async function MembersPage({
  params,
}: {
  params: Promise<{ organization: string }>;
}) {
  const { organization } = await params;
  const activeOrganization = await getOrganization({ slug: organization });

  if (!activeOrganization) {
    return notFound();
  }

  const { t } = await getTranslation({ ns: ["organization", "common"] });

  return (
    <>
      <SettingsHeading
        title={t("common:team")}
        description={t("members.header.description")}
        actions={<InviteMember organizationId={activeOrganization.id} />}
      />

      <Tabs defaultValue="members" className="w-full [contain:inline-size]">
        <TabsList>
          <TabsTrigger value="members">{t("members.title")}</TabsTrigger>
          <TabsTrigger value="invitations">
            {t("invitations.title")}
          </TabsTrigger>
          <TabsTrigger value="teams">{t("teams.title")}</TabsTrigger>
        </TabsList>

        <TabsContent value="members">
          <MembersDataTable organizationId={activeOrganization.id} />
        </TabsContent>
        <TabsContent value="invitations">
          <InvitationsDataTable organizationId={activeOrganization.id} />
        </TabsContent>
        <TabsContent value="teams">
          <TeamsPanel organizationId={activeOrganization.id} />
        </TabsContent>
      </Tabs>
    </>
  );
}
