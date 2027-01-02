import { queryOptions } from "@tanstack/react-query";

import { api } from "~/lib/api/client";
import { RecordsApiError, unwrap } from "~/modules/common/records/errors";

import type { InferResponseType } from "hono/client";

/** Typed reads for the agent screens (#97): no raw fetch + zod. */
const org = () => api.organizations[":id"];

type AgentsRoute = (typeof api.organizations)[":id"]["agents"];
type AgentStatsRoute = (typeof api.organizations)[":id"]["overview"]["agents"];

export type AgentList = InferResponseType<AgentsRoute["$get"], 200>;
export type AgentStats = InferResponseType<AgentStatsRoute["$get"], 200>;
export type AgentStatsRow = AgentStats["agents"][number];
export type AgentDetail = InferResponseType<
  AgentsRoute[":agentId"]["$get"],
  200
>;

export const agents = {
  /** The off switch: a paused agent leaves every message to the team. */
  setStatus: (orgId: string, agentId: string, status: "active" | "paused") =>
    unwrap(
      org().agents[":agentId"].status.$put({
        param: { id: orgId, agentId },
        json: { status },
      }),
    ),
  queries: {
    list: (orgId: string) =>
      queryOptions({
        queryKey: ["agents", orgId],
        queryFn: () =>
          unwrap(org().agents.$get({ param: { id: orgId }, query: {} })),
      }),
    stats: (orgId: string) =>
      queryOptions({
        queryKey: ["agent-stats", orgId],
        queryFn: () =>
          unwrap(org().overview.agents.$get({ param: { id: orgId } })),
      }),
    detail: (orgId: string, agentId: string) =>
      queryOptions({
        queryKey: ["agent", orgId, agentId],
        enabled: !!orgId && !!agentId,
        // A missing agent stays missing: say so at once.
        retry: (count, error) =>
          !(error instanceof RecordsApiError && error.status < 500) &&
          count < 2,
        queryFn: () =>
          unwrap(
            org().agents[":agentId"].$get({ param: { id: orgId, agentId } }),
          ),
      }),
  },
};
