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
import { MissionsView } from "~/modules/missions/components/missions-view";

export const generateMetadata = getMetadata({
  title: "common:missions",
  description: "dashboard:missions.description",
});

export default async function MissionsPage({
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

  // The missions API is admin and above: send plain members home instead of
  // rendering a page whose every request answers 403.
  const member = await getMemberByUserId({
    organizationId: activeOrganization.id,
    userId: session?.user?.id ?? "",
  });
  if (!canAccessNav("missions", toNavRole(member?.role))) {
    return redirect(pathsConfig.dashboard.organization(organization).index);
  }

  return <MissionsView />;
}
