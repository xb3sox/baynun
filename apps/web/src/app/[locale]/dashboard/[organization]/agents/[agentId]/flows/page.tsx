import { Suspense } from "react";

import { getMetadata } from "~/lib/metadata";
import { AgentPageSkeleton } from "~/modules/agents/components/agent-page-skeleton";
import { AgentFlowsView } from "~/modules/agents/flows/flows-view";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.tabs.flows",
  description: "dashboard:organization.home.description",
});

export default async function AgentFlowsPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <Suspense fallback={<AgentPageSkeleton />}>
      <AgentFlowsView agentId={agentId} />
    </Suspense>
  );
}
