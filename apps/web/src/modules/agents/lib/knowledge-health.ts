import { queryOptions } from "@tanstack/react-query";

import { api } from "~/lib/api/client";
import { unwrap } from "~/modules/common/records/errors";

import type { InferResponseType } from "hono/client";

/**
 * Knowledge health (#623): which ready sources make the agent answer badly.
 * The key sits under the sources key, so a change to the list refreshes it,
 * and it names the ready sources and when each last changed, so a source
 * that finishes indexing (seen by the list's polling) refreshes it too.
 */

type HealthRoute =
  (typeof api.organizations)[":id"]["agents"][":agentId"]["sources"]["health"];

export type KnowledgeHealth = InferResponseType<HealthRoute["$get"], 200>;
export type SourceHealthFlag =
  KnowledgeHealth["sources"][number]["flags"][number];

export const knowledgeHealthQuery = (
  orgId: string,
  agentId: string,
  sources: readonly HealthListedSource[],
) => {
  const ready = sources
    .filter((source) => source.status === "ready")
    .map((source) => `${source.id}@${source.updatedAt}`)
    .sort()
    .join(",");
  return queryOptions({
    queryKey: ["sources", orgId, agentId, "health", ready] as const,
    // Only ready sources are checked: with none, there is nothing to show.
    enabled: !!orgId && !!agentId && ready !== "",
    queryFn: () =>
      unwrap(
        api.organizations[":id"].agents[":agentId"].sources.health.$get({
          param: { id: orgId, agentId },
        }),
      ),
  });
};

export interface HealthListedSource {
  id: string;
  name: string;
  status: string;
  updatedAt: string;
}
