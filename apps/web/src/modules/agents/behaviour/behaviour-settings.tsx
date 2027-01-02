"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { DEFAULT_TIME_ZONE } from "@workspace/shared/constants";

import { SettingsForm } from "~/modules/common/layout/dashboard/settings-card";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";
import { organization } from "~/modules/organization/lib/api";

import { AfterChatSection } from "../analysis/after-chat-section";
import { AgentPageSkeleton } from "../components/agent-page-skeleton";
import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import { agentBehaviourQuery, toBusinessHoursDraft } from "./behaviour";
import { BehaviourReadOnly } from "./behaviour-read-only";
import { ConversationSection } from "./conversation-section";
import { HoursSection } from "./hours-section";
import { InstructionsSection } from "./instructions-section";
import { ProceduresSection } from "./procedures-section";
import { useBehaviourForm } from "./use-behaviour-form";

import type { AgentBehaviour, BusinessHoursDraft } from "./behaviour";

/**
 * How the agent behaves: first what waits for a publish (instructions and
 * procedures, issue #476), then what is live once saved (issues #101, #477).
 */
export function AgentBehaviourSettings({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const permission = usePermission({ agent: ["update"] });
  const query = useQuery(agentBehaviourQuery(orgId, agentId));
  // New business hours start in the workspace's zone (issue #213).
  const timeZoneQuery = useQuery({
    ...organization.queries.timeZone(orgId),
    enabled: !!orgId,
  });

  // A failed refresh keeps the page, and what was typed in it.
  if (query.isError && !query.data) {
    return (
      <LoadErrorRow
        title={t("agents.behaviour.loadError")}
        retryLabel={t("agents.retry")}
        onRetry={() => query.refetch()}
      />
    );
  }
  // Wait for the role too, so editors never flash the read-only note.
  if (!query.data || timeZoneQuery.isPending || permission.isLoading) {
    return <AgentPageSkeleton />;
  }

  const props = {
    orgId,
    agentId,
    behaviour: query.data,
    hours: toBusinessHoursDraft(
      query.data.agent.businessHours,
      timeZoneQuery.data?.timeZone ?? DEFAULT_TIME_ZONE,
    ),
  };
  if (!permission.allowed) return <BehaviourReadOnly {...props} />;
  return (
    <SettingsForm>
      <BehaviourForm key={agentId} {...props} />
    </SettingsForm>
  );
}

function BehaviourForm({
  orgId,
  agentId,
  behaviour: { agent, latestVersion },
  hours,
}: {
  orgId: string;
  agentId: string;
  behaviour: AgentBehaviour;
  hours: BusinessHoursDraft;
}) {
  const { t } = useTranslation("common");
  const changed = useAgentWorkspace().detail?.changedFields ?? [];
  const ids = { orgId, agentId };
  const form = useBehaviourForm({
    ...ids,
    saved: {
      instructions: latestVersion?.systemPrompt ?? "",
      modelName: latestVersion?.modelName,
      prompts: agent.suggestedPrompts ?? [],
    },
  });

  return (
    <>
      <div
        role="region"
        aria-label={t("ui.liveWhenPublished")}
        className="flex flex-col gap-6"
      >
        <InstructionsSection
          {...ids}
          isWaiting={changed.includes("systemPrompt")}
          value={form.instructions}
          onChange={form.changeInstructions}
          isEmpty={form.isEmpty}
          variables={agent.promptVariables ?? null}
        />
        <ProceduresSection
          {...ids}
          isWaiting={changed.includes("procedures")}
          saved={latestVersion?.procedures ?? []}
        />
      </div>
      <div
        role="region"
        aria-label={t("ui.liveWhenSaved")}
        // A section drops its line when it comes first; here it follows one.
        className="flex flex-col gap-6 [&>section:first-child]:border-bs [&>section:first-child]:pt-8"
      >
        <ConversationSection
          {...ids}
          prompts={form.prompts}
          promptsError={form.promptsError}
          onPromptsChange={form.changePrompts}
          newPrompt={form.newPrompt}
          followUps={agent.followUpSuggestions ?? false}
          clarify={agent.clarifyingQuestions ?? true}
        />
        <HoursSection {...ids} saved={hours} />
        <AfterChatSection {...ids} saved={agent.analysisSettings ?? null} />
      </div>
    </>
  );
}
