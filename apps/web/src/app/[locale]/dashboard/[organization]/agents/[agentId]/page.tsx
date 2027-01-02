import { Suspense } from "react";

import { getMetadata } from "~/lib/metadata";
import { AgentPageSkeleton } from "~/modules/agents/components/agent-page-skeleton";
import { PlaygroundView } from "~/modules/agents/components/playground-view";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.review.testChat",
  description: "dashboard:organization.home.description",
});

export default async function AgentTestPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <Suspense fallback={<AgentPageSkeleton />}>
      <PlaygroundView agentId={agentId} variant="page" className="h-full" />
    </Suspense>
  );
}
