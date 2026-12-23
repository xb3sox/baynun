"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { useApiErrorText } from "../../hooks/use-api-error-text";
import {
  MAX_EVAL_SCENARIOS,
  SCENARIO_TEMPLATES,
  deleteScenario,
  draftFromScenario,
  draftFromTemplate,
  emptyScenarioDraft,
  fetchEvalRun,
  fetchEvalRuns,
  fetchScenarios,
  isRunActive,
  runKey,
  runsKey,
  scenariosKey,
  setPublishGate,
  startEvalRun,
} from "../lib/evals-api";
import {
  FeedbackComparisonCard,
  RunResults,
  RunStatusBadge,
} from "./run-results";
import { ScenarioFormDialog } from "./scenario-form-dialog";

import type {
  EvalRunSummary,
  EvalScenario,
  ScenarioDraft,
} from "../lib/evals-api";

const POLL_MS = 2_000;

/**
 * Simulated-customer tests (#511): scenarios per agent, runs scored per
 * agent version, and the owner's switch that blocks publishing until the
 * newest version passed. Members see everything read-only.
 */
export function EvalsView({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const orgId = activeOrganization?.id ?? "";
  const managePermission = usePermission({ agent: ["update"] });
  const gatePermission = usePermission({ agent: ["publish"] });
  const canManage = managePermission.allowed;
  const [editing, setEditing] = useState<{
    scenarioId?: string;
    draft: ScenarioDraft;
  } | null>(null);
  const [deleting, setDeleting] = useState<EvalScenario | null>(null);

  const scenariosQuery = useQuery({
    queryKey: scenariosKey(orgId, agentId),
    queryFn: () => fetchScenarios(orgId, agentId),
    enabled: !!orgId,
  });
  const runsQuery = useQuery({
    queryKey: runsKey(orgId, agentId),
    queryFn: () => fetchEvalRuns(orgId, agentId),
    enabled: !!orgId,
    refetchInterval: (query) =>
      isRunActive(query.state.data?.runs[0]) ? POLL_MS : false,
  });
  const latestRun = runsQuery.data?.runs[0];
  const latestRunQuery = useQuery({
    queryKey: runKey(orgId, agentId, latestRun?.id ?? ""),
    queryFn: () => fetchEvalRun(orgId, agentId, latestRun?.id ?? ""),
    enabled: !!orgId && !!latestRun,
    refetchInterval: (query) =>
      isRunActive(query.state.data) ? POLL_MS : false,
  });

  const refreshRuns = () =>
    queryClient.invalidateQueries({ queryKey: runsKey(orgId, agentId) });

  const start = useMutation({
    mutationFn: () => startEvalRun(orgId, agentId),
    onSuccess: async () => {
      toast.add({ title: t("agents.evals.run.started"), type: "success" });
      await refreshRuns();
    },
    onError: (error) => toast.add({ title: errorText(error), type: "error" }),
  });

  const gate = useMutation({
    mutationFn: (blocked: boolean) => setPublishGate(orgId, agentId, blocked),
    onSuccess: async () => {
      toast.add({ title: t("agents.evals.gate.saved"), type: "success" });
      await refreshRuns();
    },
    onError: (error) => toast.add({ title: errorText(error), type: "error" }),
  });

  const remove = useMutation({
    mutationFn: (scenarioId: string) =>
      deleteScenario(orgId, agentId, scenarioId),
    onSuccess: async () => {
      toast.add({
        title: t("agents.evals.scenarios.deleted"),
        type: "success",
      });
      setDeleting(null);
      await queryClient.invalidateQueries({
        queryKey: scenariosKey(orgId, agentId),
      });
    },
    onError: (error) => toast.add({ title: errorText(error), type: "error" }),
  });

  if (!orgId || scenariosQuery.isPending || runsQuery.isPending) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (scenariosQuery.isError || runsQuery.isError) {
    return (
      <LoadErrorRow
        title={t("agents.evals.loadError")}
        fix={errorText(scenariosQuery.error ?? runsQuery.error)}
        retryLabel={t("agents.retry")}
        onRetry={() => {
          void scenariosQuery.refetch();
          void runsQuery.refetch();
        }}
      />
    );
  }

  const scenarios = scenariosQuery.data;
  const overview = runsQuery.data;
  const isFull = scenarios.length >= MAX_EVAL_SCENARIOS;
  const isRunning = isRunActive(latestRun) || start.isPending;
  const latestDetail =
    latestRunQuery.data?.id === latestRun?.id ? latestRunQuery.data : undefined;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold">{t("agents.evals.title")}</h2>
          <p className="text-muted-foreground text-sm">
            {t("agents.evals.description")}
          </p>
          {!managePermission.isLoading && !canManage && (
            <p className="text-muted-foreground flex items-center gap-1.5 text-sm">
              <Icons.Lock aria-hidden className="size-3.5 shrink-0" />
              {t("agents.evals.readOnly")}
            </p>
          )}
        </div>
        {canManage && (
          <Button
            className="w-full sm:w-auto"
            disabled={isRunning || scenarios.length === 0}
            onClick={() => start.mutate()}
          >
            {isRunning ? (
              <Spinner aria-hidden />
            ) : (
              <Icons.SendHorizontal aria-hidden className="rtl:-scale-x-100" />
            )}
            {isRunning
              ? t("agents.evals.run.running")
              : t("agents.evals.run.start")}
          </Button>
        )}
      </div>

      {latestRun && (
        <a
          href="#eval-latest-title"
          className="text-primary inline-flex min-h-11 items-center self-start text-sm underline underline-offset-4"
        >
          {t("agents.evals.jumpResults")}
        </a>
      )}
      <section
        aria-labelledby="eval-gate-title"
        className="bg-card flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex min-w-0 flex-col gap-1">
          <h3 id="eval-gate-title" className="font-medium">
            {t("agents.evals.gate.title")}
          </h3>
          <p className="text-muted-foreground text-sm">
            {t("agents.evals.gate.description")}
          </p>
          {overview.latestVersion && (
            <p className="flex items-center gap-1.5 text-sm">
              {overview.latestVersionPassed ? (
                <Icons.CircleCheck
                  aria-hidden
                  className="text-success size-4 shrink-0"
                />
              ) : (
                <Icons.Info
                  aria-hidden
                  className="text-muted-foreground size-4 shrink-0"
                />
              )}
              {t(
                overview.latestVersionPassed
                  ? "agents.evals.gate.passed"
                  : "agents.evals.gate.notPassed",
                { version: overview.latestVersion.versionNumber },
              )}
            </p>
          )}
          {!gatePermission.isLoading && !gatePermission.allowed && (
            <p className="text-muted-foreground flex items-center gap-1.5 text-sm">
              <Icons.Lock aria-hidden className="size-3.5 shrink-0" />
              {t("agents.evals.gate.ownerOnly")}
            </p>
          )}
        </div>
        <Switch
          className="shrink-0"
          checked={overview.blockPublishOnFailedEval}
          disabled={!gatePermission.allowed || gate.isPending}
          aria-labelledby="eval-gate-title"
          onCheckedChange={(blocked) => gate.mutate(blocked)}
        />
      </section>

      <section
        aria-labelledby="eval-scenarios-title"
        className="flex flex-col gap-3"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-0.5">
            <h3 id="eval-scenarios-title" className="font-medium">
              {t("agents.evals.scenarios.title")}
            </h3>
            <p className="text-muted-foreground text-xs">
              {t("agents.evals.scenarios.limit", { max: MAX_EVAL_SCENARIOS })}
            </p>
          </div>
          {canManage && (
            <Button
              variant="outline"
              className="w-full sm:w-auto"
              disabled={isFull}
              onClick={() => setEditing({ draft: emptyScenarioDraft() })}
            >
              <Icons.Plus />
              {t("agents.evals.scenarios.new")}
            </Button>
          )}
        </div>

        {canManage && !isFull && (
          <div className="flex flex-col gap-2">
            <p className="text-muted-foreground text-sm">
              {t("agents.evals.scenarios.fromTemplate")}
            </p>
            <div className="flex flex-wrap gap-2">
              {SCENARIO_TEMPLATES.map((template) => (
                <Button
                  key={template.id}
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setEditing({ draft: draftFromTemplate(template, t) })
                  }
                >
                  <Icons.Plus aria-hidden />
                  {t(`agents.evals.templates.${template.id}.name`)}
                </Button>
              ))}
            </div>
          </div>
        )}

        {scenarios.length === 0 ? (
          <div className="bg-card flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-10 text-center">
            <Icons.MessageCircle
              aria-hidden
              className="text-muted-foreground size-6"
            />
            <p className="font-medium">
              {t("agents.evals.scenarios.emptyTitle")}
            </p>
            <p className="text-muted-foreground max-w-md text-sm">
              {t("agents.evals.scenarios.emptyDescription")}
            </p>
          </div>
        ) : (
          <ul className="flex flex-col gap-3">
            {scenarios.map((scenario) => (
              <li
                key={scenario.id}
                className="bg-card flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-1.5">
                  <bdi dir="auto" className="font-medium">
                    {scenario.name}
                  </bdi>
                  <p
                    dir="auto"
                    className="text-muted-foreground line-clamp-2 text-sm"
                  >
                    {scenario.goal}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge variant="outline">
                      {t(`agents.evals.dialects.${scenario.dialect}`)}
                    </Badge>
                    <Badge variant="secondary">
                      {t(`agents.evals.outcomes.${scenario.expectedOutcome}`)}
                    </Badge>
                    <Badge variant="outline">
                      {t("agents.evals.scenarios.turns", {
                        turns: scenario.maxTurns,
                      })}
                    </Badge>
                  </div>
                </div>
                {canManage && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("agents.evals.scenarios.edit", {
                        name: scenario.name,
                      })}
                      onClick={() =>
                        setEditing({
                          scenarioId: scenario.id,
                          draft: draftFromScenario(scenario),
                        })
                      }
                    >
                      <Icons.Pencil />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("agents.evals.scenarios.delete", {
                        name: scenario.name,
                      })}
                      onClick={() => setDeleting(scenario)}
                    >
                      <Icons.Trash />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-labelledby="eval-latest-title"
        className="flex flex-col gap-3"
      >
        <h3
          id="eval-latest-title"
          tabIndex={-1}
          className="scroll-mt-24 font-medium"
        >
          {t("agents.evals.run.latestTitle")}
        </h3>
        {latestRun ? (
          <>
            <RunSummaryRow run={latestRun} />
            {latestRun.simulator === "fake" && (
              <p className="text-muted-foreground flex items-start gap-1.5 text-sm">
                <Icons.Info aria-hidden className="mt-0.5 size-4 shrink-0" />
                {t("agents.evals.run.offlineNote")}
              </p>
            )}
            {latestDetail?.feedbackComparison && (
              <FeedbackComparisonCard
                comparison={latestDetail.feedbackComparison}
              />
            )}
            {latestDetail && latestDetail.results.length > 0 && (
              <RunResults results={latestDetail.results} />
            )}
            {latestRunQuery.isError && (
              <LoadErrorRow
                title={t("agents.evals.loadError")}
                fix={errorText(latestRunQuery.error)}
                retryLabel={t("agents.retry")}
                onRetry={() => void latestRunQuery.refetch()}
              />
            )}
          </>
        ) : (
          <p className="text-muted-foreground text-sm">
            {t("agents.evals.run.empty")}
          </p>
        )}
      </section>

      {overview.runs.length > 1 && (
        <section
          aria-labelledby="eval-history-title"
          className="flex flex-col gap-3"
        >
          <h3 id="eval-history-title" className="font-medium">
            {t("agents.evals.run.historyTitle")}
          </h3>
          <ul className="flex flex-col gap-2">
            {overview.runs.slice(1).map((run) => (
              <li key={run.id}>
                <RunSummaryRow run={run} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {editing && (
        <ScenarioFormDialog
          orgId={orgId}
          agentId={agentId}
          scenarioId={editing.scenarioId}
          initialDraft={editing.draft}
          onClose={() => setEditing(null)}
        />
      )}

      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("agents.evals.delete.title")}</DialogTitle>
            <DialogDescription>
              <bdi dir="auto" className="text-foreground font-medium">
                {deleting?.name}
              </bdi>{" "}
              {t("agents.evals.delete.description")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={remove.isPending}
              onClick={() => setDeleting(null)}
            >
              {t("agents.evals.form.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => deleting && remove.mutate(deleting.id)}
            >
              {remove.isPending && <Spinner aria-hidden />}
              {t("agents.evals.delete.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function RunSummaryRow({ run }: { run: EvalRunSummary }) {
  const { t, i18n } = useTranslation("dashboard");
  const when = new Intl.DateTimeFormat(i18n.language, {
    numberingSystem: "latn",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(run.createdAt));

  return (
    <div className="bg-card flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <RunStatusBadge status={run.status} />
        <span className="text-sm">
          {t("agents.evals.run.summary", {
            version: run.versionNumber,
            passed: run.passedCount,
            total: run.scenarioCount,
          })}
        </span>
      </div>
      <time dateTime={run.createdAt} className="text-muted-foreground text-xs">
        {when}
      </time>
    </div>
  );
}
