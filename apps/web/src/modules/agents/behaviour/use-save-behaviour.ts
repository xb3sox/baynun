"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";

import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import { agents } from "../lib/api";
import { toApiError } from "../lib/api-error";
import { agentBehaviourQuery } from "./behaviour";

import type { AnalysisSettingsPatch } from "../analysis/analysis";
import type { AgentBehaviour, BusinessHoursPatch } from "./behaviour";
import type { ProcedurePayload } from "./procedures";

export interface BehaviourPatch {
  /** Saved on a new version, like the procedures. */
  systemPrompt?: string;
  modelName?: string;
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

/** What waits in a new version until the agent is published. */
const VERSIONED = ["systemPrompt", "modelName", "procedures"] as const;

/**
 * PATCHes behaviour settings and refreshes every view of the agent (the test
 * chat reads the starter questions from the behaviour query). Callers show
 * `error` beside the setting.
 */
export function useSaveBehaviour({
  orgId,
  agentId,
}: {
  orgId: string;
  agentId: string;
}) {
  const { t } = useTranslation("dashboard");
  const { openTest } = useAgentWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (patch: BehaviourPatch) => {
      const res = await api.organizations[":id"].agents[":agentId"].$patch({
        param: { id: orgId, agentId },
        json: patch,
      });
      if (!res.ok) throw await toApiError(res);
      return res.json();
    },
    onSuccess: async (saved, patch) => {
      const { systemPrompt, suggestedPrompts } = patch;
      queryClient.setQueryData(
        agents.queries.detail(orgId, agentId).queryKey,
        (old) =>
          old && saved.version
            ? {
                ...old,
                latestVersion: { ...old.latestVersion, ...saved.version },
                // The header offers to publish them at once.
                changedFields: [
                  ...new Set([
                    ...old.changedFields,
                    ...VERSIONED.filter((field) => patch[field] !== undefined),
                  ]),
                ],
              }
            : old,
      );
      // So a saved text does not show its old self while it is read again.
      queryClient.setQueryData<AgentBehaviour>(
        agentBehaviourQuery(orgId, agentId).queryKey,
        (old) =>
          old && {
            agent: {
              ...old.agent,
              ...(suggestedPrompts && { suggestedPrompts }),
            },
            latestVersion: old.latestVersion && {
              ...old.latestVersion,
              ...(systemPrompt && { systemPrompt }),
            },
          },
      );
      toast.add(
        saved.version
          ? {
              title: t("agents.settingsPage.savedDraft"),
              type: "success",
              actionProps: {
                children: t("agents.dock.testIt"),
                onClick: openTest,
              },
            }
          : { title: t("agents.behaviour.saved"), type: "success" },
      );
      void queryClient.invalidateQueries({ queryKey: ["agents", orgId] });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["agent-behaviour", orgId, agentId],
        }),
        queryClient.invalidateQueries({ queryKey: ["agent", orgId, agentId] }),
      ]);
    },
    // Shown beside the setting; skips the default toast.
    onError: () => undefined,
  });
}
