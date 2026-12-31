import { Suspense } from "react";

import { getMetadata } from "~/lib/metadata";
import { UnansweredQueue } from "~/modules/agents/components/unanswered-queue";
import { UnansweredSkeleton } from "~/modules/agents/components/unanswered-skeleton";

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
    <Suspense fallback={<UnansweredSkeleton />}>
      <UnansweredQueue agentId={agentId} />
    </Suspense>
  );
}
