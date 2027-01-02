import { Suspense } from "react";

import { getMetadata } from "~/lib/metadata";
import { AgentPageSkeleton } from "~/modules/agents/components/agent-page-skeleton";
import { EvalsView } from "~/modules/agents/evals/components/evals-view";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.tabs.evals",
  description: "dashboard:organization.home.description",
});

export default async function AgentEvalsPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <Suspense fallback={<AgentPageSkeleton />}>
      <EvalsView agentId={agentId} />
    </Suspense>
  );
}
