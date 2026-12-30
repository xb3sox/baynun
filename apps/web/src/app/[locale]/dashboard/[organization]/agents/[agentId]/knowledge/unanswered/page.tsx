import { Suspense } from "react";

import { getMetadata } from "~/lib/metadata";
import { AgentPageSkeleton } from "~/modules/agents/components/agent-page-skeleton";
import { UnansweredQueue } from "~/modules/agents/components/unanswered-queue";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.unanswered.title",
  description: "dashboard:agents.unanswered.description",
});

export default async function AgentUnansweredPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <Suspense fallback={<AgentPageSkeleton />}>
      <UnansweredQueue agentId={agentId} />
    </Suspense>
  );
}
