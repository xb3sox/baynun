"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { DEFAULT_TIME_ZONE } from "@workspace/shared/constants";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";
import { organization } from "~/modules/organization/lib/api";

import { AnalysisSettingsEditor } from "../analysis/analysis-settings-editor";
import { agentBehaviourQuery, toBusinessHoursDraft } from "./behaviour";
import { BusinessHoursEditor } from "./business-hours-editor";
import { ClarifyEditor } from "./clarify-editor";
import { FollowUpsEditor } from "./follow-ups-editor";
import { ProceduresEditor } from "./procedures-editor";
import { PromptVariablesEditor } from "./prompt-variables-editor";
import { StarterPromptsEditor } from "./starter-prompts-editor";

import type { ReactNode } from "react";

/**
 * Starter questions, follow-up replies, business hours and prompt variables
 * (issue #101), procedures (issue #476) and conversation analysis (issue
 * #477). Each card saves on its own; editors remount on fresh data so a save
 * resets them.
 */
export function AgentBehaviourSettings({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const permission = usePermission({ agent: ["update"] });
  const canEdit = permission.allowed;
  const query = useQuery(agentBehaviourQuery(orgId, agentId));
  // New business hours start in the workspace's zone (issue #213).
  const timeZoneQuery = useQuery({
    ...organization.queries.timeZone(orgId),
    enabled: !!orgId,
  });

  if (query.isError) {
    return (
      <LoadErrorRow
        title={t("agents.behaviour.loadError")}
        retryLabel={t("agents.retry")}
        onRetry={() => void query.refetch()}
      />
    );
  }
  // Wait for the role too, so editors never flash the read-only note.
  if (!query.data || timeZoneQuery.isPending || permission.isLoading) {
    return <Skeleton className="h-64 w-full" />;
  }

  const { agent, latestVersion } = query.data;
  const prompts = agent.suggestedPrompts ?? [];
  const hours = toBusinessHoursDraft(
    agent.businessHours,
    timeZoneQuery.data?.timeZone ?? DEFAULT_TIME_ZONE,
  );
  const variables = agent.promptVariables ?? null;
  const followUps = agent.followUpSuggestions ?? false;
  const clarify = agent.clarifyingQuestions ?? true;
  const procedures = latestVersion?.procedures ?? [];
  const analysis = agent.analysisSettings ?? null;

  // Every card saves to the agent itself except procedures, which save to a
  // new version that customers get on the next publish (issue #1083).
  return (
    <div className="flex flex-col gap-8">
      <Group id="applies-now" title={t("agents.behaviour.applies.now")}>
        <StarterPromptsEditor
          key={`prompts-${JSON.stringify(prompts)}`}
          orgId={orgId}
          agentId={agentId}
          saved={prompts}
          canEdit={canEdit}
        />
        <FollowUpsEditor
          key={`follow-ups-${String(followUps)}`}
          orgId={orgId}
          agentId={agentId}
          saved={followUps}
          canEdit={canEdit}
        />
        <ClarifyEditor
          key={`clarify-${String(clarify)}`}
          orgId={orgId}
          agentId={agentId}
          saved={clarify}
          canEdit={canEdit}
        />
        <BusinessHoursEditor
          key={`hours-${JSON.stringify(hours)}`}
          orgId={orgId}
          agentId={agentId}
          saved={hours}
          canEdit={canEdit}
        />
        <PromptVariablesEditor
          key={`variables-${JSON.stringify(variables)}`}
          orgId={orgId}
          agentId={agentId}
          saved={variables}
          instructions={latestVersion?.systemPrompt ?? ""}
          canEdit={canEdit}
        />
        <AnalysisSettingsEditor
          key={`analysis-${JSON.stringify(analysis)}`}
          orgId={orgId}
          agentId={agentId}
          saved={analysis}
          canEdit={canEdit}
        />
      </Group>
      <Group
        id="applies-on-publish"
        title={t("agents.behaviour.applies.later")}
      >
        <ProceduresEditor
          orgId={orgId}
          agentId={agentId}
          saved={procedures}
          canEdit={canEdit}
        />
      </Group>
    </div>
  );
}

function Group({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-6">
      <h2 id={id} className="font-heading text-lg font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}
