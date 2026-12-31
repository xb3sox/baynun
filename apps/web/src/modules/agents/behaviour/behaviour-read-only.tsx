"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";

import {
  SettingsCard,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { inbox } from "~/modules/inbox/lib/api";

import { actionsKey, fetchActions } from "../actions/lib/actions-api";
import { useAnalysisNames } from "../analysis/use-analysis-names";
import { toVariableRows } from "./behaviour";
import { HoursSummary } from "./hours-summary";
import { ProcedureFacts } from "./procedures-section";

import type { SavedAnalysisSettings } from "../analysis/analysis";
import type { AgentBehaviour, BusinessHoursDraft } from "./behaviour";
import type { ReactNode } from "react";

/** The same page for a member: plain text, and who can change it. */
export function BehaviourReadOnly({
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
  const { t } = useTranslation("dashboard");
  const actions = useQuery({
    queryKey: actionsKey(orgId, agentId),
    queryFn: () => fetchActions(orgId, agentId),
    enabled: !!orgId,
  }).data;
  const variables = toVariableRows(agent.promptVariables);
  const procedures = latestVersion?.procedures ?? [];
  const prompts = agent.suggestedPrompts ?? [];
  const analysis = agent.analysisSettings;
  const state = (isOn: boolean) =>
    t(isOn ? "agents.behaviour.on" : "agents.behaviour.off");

  return (
    <div className="flex w-full max-w-180 min-w-0 flex-col gap-6 pt-2">
      <p className="text-muted-foreground text-sm">
        {t("agents.behaviour.readOnly")}
      </p>
      <Section title={t("agents.behaviour.instructions.title")}>
        <p className="text-muted-foreground max-w-prose wrap-anywhere whitespace-pre-line">
          <bdi>{latestVersion?.systemPrompt || t("agents.behaviour.none")}</bdi>
        </p>
        {variables.length > 0 ? (
          <dl className="flex flex-col gap-4">
            <Value label={t("agents.behaviour.variables.title")}>
              {variables.map((row) => (
                <span key={row.key} className="block">
                  <bdi dir="ltr" translate="no">
                    {row.key}
                  </bdi>
                  {": "}
                  <bdi>{row.value}</bdi>
                </span>
              ))}
            </Value>
          </dl>
        ) : null}
      </Section>
      <Section title={t("agents.behaviour.procedures.title")}>
        {procedures.length > 0 ? (
          <ul className="divide-y">
            {procedures.map((procedure) => (
              <li key={procedure.id} className="py-3 first:pt-0 last:pb-0">
                <bdi className="font-medium wrap-anywhere">
                  {procedure.name}
                </bdi>
                <ProcedureFacts procedure={procedure} actions={actions} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">{t("agents.behaviour.none")}</p>
        )}
      </Section>
      <Section title={t("agents.behaviour.conversation.title")}>
        <dl className="flex flex-col gap-4">
          <Value label={t("agents.behaviour.prompts.title")}>
            {prompts.length > 0
              ? prompts.map((prompt) => (
                  <span key={prompt} className="block">
                    <bdi>{prompt}</bdi>
                  </span>
                ))
              : t("agents.behaviour.prompts.none")}
          </Value>
          <Value label={t("agents.behaviour.followUps.enable")}>
            {state(agent.followUpSuggestions ?? false)}
          </Value>
          <Value label={t("agents.behaviour.clarify.enable")}>
            {state(agent.clarifyingQuestions ?? true)}
          </Value>
        </dl>
      </Section>
      <Section title={t("agents.behaviour.hours.title")}>
        {hours.enabled ? (
          <dl className="flex flex-col gap-4">
            <Value label={t("agents.behaviour.hours.schedule")}>
              <HoursSummary hours={hours} />
            </Value>
            {hours.offlineReply ? (
              <Value label={t("agents.behaviour.hours.offlineLabel")}>
                <bdi className="whitespace-pre-line">{hours.offlineReply}</bdi>
              </Value>
            ) : null}
          </dl>
        ) : (
          <p className="text-muted-foreground">
            {t("agents.behaviour.hours.always")}
          </p>
        )}
      </Section>
      <Section title={t("agents.behaviour.analysis.title")}>
        <dl className="flex flex-col gap-4">
          <Value label={t("agents.behaviour.analysis.handoff.label")}>
            {state(analysis?.negativeSentimentHandoff ?? false)}
          </Value>
          <Value label={t("agents.behaviour.analysis.details")}>
            {analysis?.fields.length
              ? analysis.fields.map((field) => (
                  <span key={field.key} className="block">
                    <bdi>{field.name}</bdi>
                    {": "}
                    {t(`agents.behaviour.analysis.types.${field.type}`)}
                  </span>
                ))
              : t("agents.behaviour.analysis.none")}
          </Value>
          <Value label={t("agents.behaviour.analysis.rulesRow")}>
            {analysis?.rules.length ? (
              <Rules orgId={orgId} analysis={analysis} />
            ) : (
              t("agents.behaviour.analysis.none")
            )}
          </Value>
        </dl>
      </Section>
    </div>
  );
}

/** "When Sentiment is Negative: priority High, labels Refund". */
function Rules({
  orgId,
  analysis,
}: {
  orgId: string;
  analysis: SavedAnalysisSettings;
}) {
  const { t } = useTranslation("dashboard");
  const { fieldName, valueName } = useAnalysisNames(analysis.fields);
  const labels = useQuery({
    ...inbox.queries.labels(orgId),
    enabled: !!orgId,
  }).data?.labels;

  return analysis.rules.map((rule, index) => {
    const names = (labels ?? [])
      .filter((label) => rule.labelIds?.includes(label.id))
      .map((label) => label.name);
    return (
      <span key={index} className="block">
        {t("agents.behaviour.analysis.rules.when")}{" "}
        <bdi>{fieldName(rule.field)}</bdi>{" "}
        {t("agents.behaviour.analysis.rules.equals")}{" "}
        <bdi>{valueName(rule.field, rule.equals)}</bdi>
        {rule.priority ? (
          <span className="block ps-4">
            {t("agents.behaviour.analysis.rules.setPriority")}{" "}
            {t(`agents.behaviour.analysis.priority.${rule.priority}`)}
          </span>
        ) : null}
        {names.length > 0 ? (
          <span className="block ps-4">
            {t("agents.behaviour.analysis.rules.labels")}{" "}
            <bdi>{names.join(", ")}</bdi>
          </span>
        ) : null}
      </span>
    );
  });
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <SettingsCard className="text-sm">
      <SettingsCardHeader>
        <SettingsCardTitle>{title}</SettingsCardTitle>
      </SettingsCardHeader>
      {children}
    </SettingsCard>
  );
}

function Value({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="font-medium">{label}</dt>
      <dd className="text-muted-foreground max-w-prose wrap-anywhere">
        {children}
      </dd>
    </div>
  );
}
