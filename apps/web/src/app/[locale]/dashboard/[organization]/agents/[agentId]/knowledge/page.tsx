import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { Suspense } from "react";

import { Skeleton } from "@workspace/ui-web/skeleton";

import { firstPaint } from "~/lib/api/first-paint";
import { api } from "~/lib/api/server";
import { getOrganization } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { getQueryClient } from "~/lib/query/server";
import { AgentNav } from "~/modules/agents/components/agent-nav";
import { KnowledgeView } from "~/modules/agents/components/knowledge-view";
import { sourcesKey } from "~/modules/agents/lib/knowledge-api";

export const generateMetadata = getMetadata({
  title: "common:agents",
  description: "dashboard:organization.home.description",
});

export default async function AgentKnowledgePage({
  params,
}: {
  params: Promise<{ organization: string; agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <div className="flex w-full flex-col gap-6">
      <Suspense fallback={<Skeleton className="h-16 w-full" />}>
        <AgentNav agentId={agentId} />
      </Suspense>
      <Suspense fallback={<Skeleton className="h-64 w-full" />}>
        <SourcesList params={params} />
      </Suspense>
    </div>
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
