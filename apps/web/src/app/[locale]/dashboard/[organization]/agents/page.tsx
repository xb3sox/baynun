import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { Suspense } from "react";

import { Skeleton } from "@workspace/ui-web/skeleton";

import { api } from "~/lib/api/server";
import { getOrganization } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { getQueryClient } from "~/lib/query/server";
import { AgentsView } from "~/modules/agents/components/agents-view";
import { agents } from "~/modules/agents/lib/api";

export const generateMetadata = getMetadata({
  title: "common:agents",
  description: "dashboard:organization.home.description",
});

export default function AgentsPage({
  params,
}: {
  params: Promise<{ organization: string }>;
}) {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <AgentsList params={params} />
    </Suspense>
  );
}

/**
 * Reads the list and its stats on the server (#97), so the first paint has
 * the agent cards instead of a skeleton. On a failed read the client query
 * fetches them.
 */
async function AgentsList({
  params,
}: {
  params: Promise<{ organization: string }>;
}) {
  const organization = await getOrganization({
    slug: (await params).organization,
  });
  const queryClient = getQueryClient();

  if (organization) {
    const param = { id: organization.id };
    const [list, stats] = await Promise.all([
      firstPaint(api.organizations[":id"].agents.$get({ param, query: {} })),
      firstPaint(api.organizations[":id"].overview.agents.$get({ param })),
    ]);
    if (list) {
      queryClient.setQueryData(
        agents.queries.list(organization.id).queryKey,
        list,
      );
    }
    if (stats) {
      queryClient.setQueryData(
        agents.queries.stats(organization.id).queryKey,
        stats,
      );
    }
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <AgentsView />
    </HydrationBoundary>
  );
}

/** A server read for a query's first paint; null on any failure. */
const firstPaint = <T,>(
  request: Promise<{ ok: boolean; json: () => Promise<T> }>,
): Promise<T | null> =>
  request.then((res) => (res.ok ? res.json() : null)).catch(() => null);
