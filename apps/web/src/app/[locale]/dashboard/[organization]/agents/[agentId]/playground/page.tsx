import { redirect } from "next/navigation";

import { getPathname } from "@workspace/i18n";

import { pathsConfig } from "~/config/paths";

/** The Test tab moved to the agent home; keeps old links working. */
export default async function AgentPlaygroundPage({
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
        .agents.detail(agentId),
    }),
  );
}
