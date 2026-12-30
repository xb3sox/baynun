import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { Suspense } from "react";

import { firstPaint } from "~/lib/api/first-paint";
import { api } from "~/lib/api/server";
import { getOrganization } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { getQueryClient } from "~/lib/query/server";
import { AgentPageSkeleton } from "~/modules/agents/components/agent-page-skeleton";
import { KnowledgeView } from "~/modules/agents/components/knowledge-view";
import { sourcesKey } from "~/modules/agents/lib/knowledge-api";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.knowledge",
  description: "dashboard:organization.home.description",
});

export default function AgentKnowledgePage({
  params,
}: {
  params: Promise<{ organization: string; agentId: string }>;
}) {
  return (
    <Suspense fallback={<AgentPageSkeleton />}>
      <SourcesList params={params} />
    </Suspense>
  );
}

/**
 * Reads the sources on the server (#97), so the first paint has the list
 * instead of a skeleton. On a failed read the client query fetches it.
 */
async function SourcesList({
  params,
}: {
  params: Promise<{ organization: string; agentId: string }>;
}) {
  const { organization: slug, agentId } = await params;
  const organization = await getOrganization({ slug });
  const queryClient = getQueryClient();

  if (organization) {
    const list = await firstPaint(
      api.organizations[":id"].agents[":agentId"].sources.$get({
        param: { id: organization.id, agentId },
      }),
    );
    if (list) {
      queryClient.setQueryData(
        sourcesKey(organization.id, agentId),
        list.sources,
      );
    }
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <KnowledgeView agentId={agentId} />
    </HydrationBoundary>
  );
}
