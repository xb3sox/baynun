import { Suspense } from "react";

import { Skeleton } from "@workspace/ui-web/skeleton";

import { getMetadata } from "~/lib/metadata";
import { AgentBehaviourSettings } from "~/modules/agents/behaviour/behaviour-settings";
import { AgentNav } from "~/modules/agents/components/agent-nav";
import { AgentOverviewView } from "~/modules/agents/components/agent-overview-view";

export const generateMetadata = getMetadata({
  title: "common:agents",
  description: "dashboard:organization.home.description",
});

export default async function AgentBehaviourPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <div className="flex w-full flex-col gap-6">
      <Suspense fallback={<Skeleton className="h-16 w-full" />}>
        <AgentNav agentId={agentId} />
      </Suspense>
      <Suspense fallback={<Skeleton className="h-48 w-full" />}>
        <AgentOverviewView agentId={agentId} />
      </Suspense>
      <Suspense fallback={<Skeleton className="h-64 w-full" />}>
        <AgentBehaviourSettings agentId={agentId} />
      </Suspense>
    </div>
  );
}
