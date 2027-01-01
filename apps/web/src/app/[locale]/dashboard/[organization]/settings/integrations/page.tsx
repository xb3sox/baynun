import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { notFound, redirect } from "next/navigation";

import { pathsConfig } from "~/config/paths";
import { getOrganization } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import {
  canAccessNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { getSettingsAccess } from "~/modules/organization/lib/settings-access";
import { IntegrationsView } from "~/modules/organization/settings/integrations";

import env from "../../../../../../../env.config";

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
  const activeOrganization = await getOrganization({ slug: organization });

  if (!activeOrganization) {
    return notFound();
  }

  // API keys and webhooks are admin and above (`apikey: read`).
  const access = await getSettingsAccess(activeOrganization.id);
  const role = toNavRole(access.role);
  if (!canAccessNav("integrations", role)) {
    return redirect(pathsConfig.dashboard.organization(organization).index);
  }

  return (
    <HydrationBoundary state={dehydrate(access.queryClient)}>
      <IntegrationsView
        isZapierEnabled={env.ZAPIER_ENABLED === true}
        role={role}
        isBlocked={access.isBlocked}
      />
    </HydrationBoundary>
  );
}
