import { notFound, redirect } from "next/navigation";

import { isZapierEnabled } from "@workspace/api/zapier-flag";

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
import { IntegrationsView } from "~/modules/organization/settings/integrations";

export const generateMetadata = getMetadata({
  title: "common:integrations",
  description: "dashboard:integrations.description",
});

export default async function IntegrationsPage({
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

  // API keys and webhooks are admin and above (`apikey: read`).
  const member = await getMemberByUserId({
    organizationId: activeOrganization.id,
    userId: session?.user?.id ?? "",
  });
  if (!canAccessNav("integrations", toNavRole(member?.role))) {
    return redirect(pathsConfig.dashboard.organization(organization).index);
  }

  return <IntegrationsView isZapierEnabled={isZapierEnabled()} />;
}
