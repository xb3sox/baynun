"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { toast } from "@workspace/ui-web/toast";

import { toApiError } from "../lib/api-error";

import type { AnalysisSettingsPatch } from "../analysis/analysis";
import type { BusinessHoursPatch } from "./behaviour";
import type { ProcedurePayload } from "./procedures";

interface BehaviourPatch {
  suggestedPrompts?: string[];
  businessHours?: BusinessHoursPatch;
  promptVariables?: Record<string, string>;
  followUpSuggestions?: boolean;
  /** One clarifying question for an unclear message (issue #622). */
  clarifyingQuestions?: boolean;
  /** The whole list; saved on a new version (issue #476). */
  procedures?: ProcedurePayload[];
  analysisSettings?: AnalysisSettingsPatch;
}

/**
 * PATCHes one behaviour setting and refreshes every view of the agent (the
 * Test tab reads the starter prompts from the behaviour query).
 */
export function useSaveBehaviour({
  orgId,
  agentId,
  savedTitle,
}: {
  orgId: string;
  agentId: string;
  savedTitle: string;
}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (patch: BehaviourPatch) => {
      const res = await fetch(`/api/organizations/${orgId}/agents/${agentId}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw await toApiError(res);
    },
    onSuccess: async () => {
      toast.add({ title: savedTitle, type: "success" });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["agent-behaviour", orgId, agentId],
        }),
        queryClient.invalidateQueries({ queryKey: ["agent", orgId, agentId] }),
      ]);
    },
  });
}
