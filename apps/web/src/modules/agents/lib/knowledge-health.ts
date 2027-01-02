import { keepPreviousData, queryOptions } from "@tanstack/react-query";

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
    // The list works without it, so a check that fails twice is let go.
    retry: 1,
    // A source that just became ready must not blank the others' answers.
    placeholderData: keepPreviousData,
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

/**
 * Each checked source's flags that still apply: a source that is no longer
 * listed is left out, and so is a flag that names one.
 */
export function currentFlags(
  health: KnowledgeHealth,
  sources: readonly HealthListedSource[],
): ReadonlyMap<string, readonly SourceHealthFlag[]> {
  const listed = new Set(sources.map((source) => source.id));
  return new Map(
    health.sources
      .filter((result) => listed.has(result.sourceId))
      .map((result) => [
        result.sourceId,
        result.flags.filter(
          (flag) => !flag.relatedSource || listed.has(flag.relatedSource.id),
        ),
      ]),
  );
}
