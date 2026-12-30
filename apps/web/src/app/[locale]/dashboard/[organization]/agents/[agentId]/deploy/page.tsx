import { Suspense } from "react";

import { getMetadata } from "~/lib/metadata";
import { AgentPageSkeleton } from "~/modules/agents/components/agent-page-skeleton";
import { DeployView } from "~/modules/agents/components/deploy-view";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.deploy.nav",
  description: "dashboard:organization.home.description",
});

export default async function AgentDeployPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <Suspense fallback={<AgentPageSkeleton />}>
      <DeployView agentId={agentId} />
    </Suspense>
  );
}
