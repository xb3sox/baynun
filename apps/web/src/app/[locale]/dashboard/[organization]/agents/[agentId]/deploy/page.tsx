import { Suspense } from "react";

import { Skeleton } from "@workspace/ui-web/skeleton";

import { getMetadata } from "~/lib/metadata";
import { AgentNav } from "~/modules/agents/components/agent-nav";
import { DeployView } from "~/modules/agents/components/deploy-view";

export const generateMetadata = getMetadata({
  title: "common:agents",
  description: "dashboard:organization.home.description",
});

export default async function AgentDeployPage({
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
      <Suspense fallback={<Skeleton className="h-64 w-full" />}>
        <DeployView agentId={agentId} />
      </Suspense>
    </div>
  );
}
