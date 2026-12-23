import { redirect } from "next/navigation";

import { getPathname } from "@workspace/i18n";

import { pathsConfig } from "~/config/paths";

/** Channels moved to the Deploy tab; keeps old links working. */
export default async function AgentChannelsPage({
  params,
}: {
  params: Promise<{ locale: string; organization: string; agentId: string }>;
}) {
  const { locale, organization, agentId } = await params;
  redirect(
    getPathname({
      locale,
      path: pathsConfig.dashboard
        .organization(organization)
        .agents.channels(agentId),
    }),
  );
}
