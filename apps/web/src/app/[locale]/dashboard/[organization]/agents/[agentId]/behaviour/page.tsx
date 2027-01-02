import { Suspense } from "react";

import { getMetadata } from "~/lib/metadata";
import { AgentBehaviourSettings } from "~/modules/agents/behaviour/behaviour-settings";
import { AgentPageSkeleton } from "~/modules/agents/components/agent-page-skeleton";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.tabs.behaviour",
  description: "dashboard:organization.home.description",
});

export default async function AgentBehaviourPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <Suspense fallback={<AgentPageSkeleton />}>
      <AgentBehaviourSettings agentId={agentId} />
    </Suspense>
  );
}
