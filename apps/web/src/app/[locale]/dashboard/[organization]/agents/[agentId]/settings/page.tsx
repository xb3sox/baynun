import { Suspense } from "react";

import { getMetadata } from "~/lib/metadata";
import { AgentPageSkeleton } from "~/modules/agents/components/agent-page-skeleton";
import { AgentSettingsView } from "~/modules/agents/components/agent-settings-view";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.settingsTab.title",
  description: "dashboard:organization.home.description",
});

export default async function AgentSettingsPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <Suspense fallback={<AgentPageSkeleton />}>
      <AgentSettingsView agentId={agentId} />
    </Suspense>
  );
}
