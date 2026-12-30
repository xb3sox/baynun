import { Suspense } from "react";

import { getMetadata } from "~/lib/metadata";
import { AgentPageSkeleton } from "~/modules/agents/components/agent-page-skeleton";
import { AgentReleasesView } from "~/modules/agents/components/agent-releases-view";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.review.history",
  description: "dashboard:organization.home.description",
});

export default async function AgentReleasesPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <Suspense fallback={<AgentPageSkeleton />}>
      <AgentReleasesView agentId={agentId} />
    </Suspense>
  );
}
