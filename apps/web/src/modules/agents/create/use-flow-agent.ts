import { useQuery } from "@tanstack/react-query";

import { ApiError, toApiError } from "../lib/api-error";
import { flowAgentSchema } from "../lib/flow-agent";

export function useFlowAgent(orgId: string, agentId: string | null) {
  return useQuery({
    queryKey: ["agent", orgId, agentId, "create-flow"],
    enabled: !!agentId,
    queryFn: async () => {
      const res = await fetch(`/api/organizations/${orgId}/agents/${agentId}`, {
        credentials: "include",
      });
      if (!res.ok) throw await toApiError(res);
      return flowAgentSchema.parse(await res.json());
    },
    retry: (count, error) =>
      !(error instanceof ApiError && error.status < 500) && count < 2,
  });
}

export type FlowAgentQuery = ReturnType<typeof useFlowAgent>;
