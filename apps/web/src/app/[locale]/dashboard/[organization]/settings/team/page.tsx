import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { notFound } from "next/navigation";

import { InvitationStatus, toMemberRole } from "@workspace/auth";

import { firstPaint } from "~/lib/api/first-paint";
import { api } from "~/lib/api/server";
import { authClient } from "~/lib/auth/client";
import { getOrganization } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { getSettingsAccess } from "~/modules/organization/lib/settings-access";
import { InviteMember } from "~/modules/organization/members/invite-member";
import { TeamTabs } from "~/modules/organization/members/team-tabs";
import { TwoFactorBlockNotice } from "~/modules/organization/settings/edit-two-factor-policy";

export const generateMetadata = getMetadata({
  title: "common:team",
  description: "organization:members.header.description",
});

/**
 * Settings → Team: who works here, who was asked to join, the inbox teams and
 * who takes conversations. Every member may open it; only owners and admins
 * may change it, and only they see the invitations.
 */
export default async function TeamPage({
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
  const access = await getSettingsAccess(activeOrganization.id);
  const role = access.role ? toMemberRole(access.role) : undefined;
  const isReader =
    !!role &&
    !authClient.organization.checkRolePermission({
      permissions: { invitation: ["create"] },
      role,
    });

  return (
    <>
      <SettingsHeading
        title={t("common:team")}
        description={isReader ? t("members.header.readOnly") : undefined}
        actions={
          access.isBlocked ? undefined : (
            <InviteMember organizationId={activeOrganization.id} role={role} />
          )
        }
      />
      <HydrationBoundary state={dehydrate(access.queryClient)}>
        <TwoFactorBlockNotice organizationId={activeOrganization.id} />
        {/* The API refuses every read here until they turn it on. */}
        {access.isBlocked ? null : (
          <TeamTabs
            organizationId={activeOrganization.id}
            role={role}
            firstCounts={await countPeople(activeOrganization.id, isReader)}
          />
        )}
      </HydrationBoundary>
    </>
  );
}

/** The numbers beside the tabs, so they stand there from the first paint. */
async function countPeople(organizationId: string, isReader: boolean) {
  const param = { id: organizationId };
  const one = { page: "1", perPage: "1" };
  const [members, invitations] = await Promise.all([
    firstPaint(api.organizations[":id"].members.$get({ param, query: one })),
    // Only who may invite sees them; the API refuses everyone else.
    isReader
      ? null
      : firstPaint(
          api.organizations[":id"].invitations.$get({
            param,
            query: { ...one, status: InvitationStatus.PENDING },
          }),
        ),
  ]);
  return { members: members?.total, invitations: invitations?.total };
}
