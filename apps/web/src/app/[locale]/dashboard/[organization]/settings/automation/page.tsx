import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { notFound, redirect } from "next/navigation";

import { pathsConfig } from "~/config/paths";
import { getOrganization } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import {
  canAccessNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { AutomationView } from "~/modules/inbox/components/automation/automation-view";
import { getSettingsAccess } from "~/modules/organization/lib/settings-access";

export const generateMetadata = getMetadata({
  title: "common:automation",
  description: "dashboard:automation.description",
});

export default async function AutomationPage({
  params,
}: {
  params: Promise<{ organization: string }>;
}) {
  const { organization } = await params;
  const activeOrganization = await getOrganization({ slug: organization });

  if (!activeOrganization) {
    return notFound();
  }

  // Rules and macros are managed by admins and owners (automation router).
  const access = await getSettingsAccess(activeOrganization.id);
  if (!canAccessNav("automation", toNavRole(access.role))) {
    return redirect(pathsConfig.dashboard.organization(organization).index);
  }

  return (
    <HydrationBoundary state={dehydrate(access.queryClient)}>
      <AutomationView isBlocked={access.isBlocked} />
    </HydrationBoundary>
  );
}
