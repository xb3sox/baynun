import { Suspense } from "react";

import { getMetadata } from "~/lib/metadata";
import { ActionsView } from "~/modules/agents/actions/components/actions-view";
import { AgentPageSkeleton } from "~/modules/agents/components/agent-page-skeleton";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.actions.nav",
  description: "dashboard:organization.home.description",
});

export default async function AgentActionsPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <Suspense fallback={<AgentPageSkeleton />}>
      <ActionsView agentId={agentId} />
    </Suspense>
  );
}
