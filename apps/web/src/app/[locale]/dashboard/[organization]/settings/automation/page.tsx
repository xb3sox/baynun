import { notFound, redirect } from "next/navigation";

import { pathsConfig } from "~/config/paths";
import {
  getMemberByUserId,
  getOrganization,
  getSession,
} from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import {
  canAccessNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { AutomationView } from "~/modules/inbox/components/automation/automation-view";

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
  const [activeOrganization, session] = await Promise.all([
    getOrganization({ slug: organization }),
    getSession(),
  ]);

  if (!activeOrganization) {
    return notFound();
  }

  // Rules and macros are managed by admins and owners (automation router).
  const member = await getMemberByUserId({
    organizationId: activeOrganization.id,
    userId: session?.user?.id ?? "",
  });
  if (!canAccessNav("automation", toNavRole(member?.role))) {
    return redirect(pathsConfig.dashboard.organization(organization).index);
  }

  return <AutomationView />;
}
