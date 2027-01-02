"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { SettingsForm } from "~/modules/common/layout/dashboard/settings-card";
import { formatDateTime, isolate } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { ListHeader } from "../../behaviour/list-header";
import { useSheet } from "../../behaviour/use-sheet";
import { AgentPageSkeleton } from "../../components/agent-page-skeleton";
import { useAgentWorkspace } from "../../hooks/use-agent-workspace";
import { useApiErrorText } from "../../hooks/use-api-error-text";
import {
  MAX_EVAL_SCENARIOS,
  deleteScenario,
  draftFromScenario,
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
import { CustomerList, customerRowId } from "./customer-list";
import { CustomerPicker } from "./customer-picker";
import { PublishGate } from "./publish-gate";
import { FeedbackComparisonCard, RunLine, RunResults } from "./run-results";
import { ScenarioFormSheet } from "./scenario-form-sheet";

import type {
  EvalRunDetail,
  EvalScenario,
  ScenarioDraft,
} from "../lib/evals-api";

const POLL_MS = 2_000;
const ADD_ID = "add-customer";

/** A run's detail, unless it is another run's left over. */
const detailOf = (run: EvalRunDetail | undefined, id: string | undefined) =>
  run?.id === id ? run : undefined;

/**
 * Test customers (#511): AI-played customers per agent, runs scored per
 * agent version, and the owner's switch that blocks publishing until the
 * newest version passed. Members see everything read-only.
 */
export function EvalsView({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation(["dashboard", "common"]);
  const { activeOrganization } = useActiveOrganization();
  const { publishWaiting, liveVersion } = useAgentWorkspace();
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const orgId = activeOrganization?.id ?? "";
  const managePermission = usePermission({ agent: ["update"] });
  const gatePermission = usePermission({ agent: ["publish"] });
  const canManage = managePermission.allowed;
  const sheet = useSheet<{
    scenarioId?: string;
    returnTo: string;
    draft: ScenarioDraft;
  }>();
  const [isPicking, setIsPicking] = useState(false);
  const [deleting, setDeleting] = useState<EvalScenario | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  // An earlier run being read; the latest without one.
  const [chosenRunId, setChosenRunId] = useState<string | null>(null);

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
  // A run without results yet has nothing to read: the one before it stays.
  const finishedRuns = (runsQuery.data?.runs ?? []).filter(
    (run) => !isRunActive(run),
  );
  const shownRun =
    finishedRuns.find((run) => run.id === chosenRunId) ?? finishedRuns[0];
  const runOptions = (id: string | undefined) => ({
    queryKey: runKey(orgId, agentId, id ?? ""),
    queryFn: () => fetchEvalRun(orgId, agentId, id ?? ""),
    enabled: !!orgId && !!id,
    refetchInterval: (query: {
      state: { data?: { status: string } };
    }): number | false => (isRunActive(query.state.data) ? POLL_MS : false),
  });
  const latestQuery = useQuery(runOptions(latestRun?.id));
  const shownQuery = useQuery(runOptions(shownRun?.id));

  const refreshRuns = () =>
    queryClient.invalidateQueries({ queryKey: runsKey(orgId, agentId) });

  const start = useMutation({
    mutationFn: () => startEvalRun(orgId, agentId),
    onSuccess: async () => {
      setChosenRunId(null);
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
      setIsAsking(false);
      await queryClient.invalidateQueries({
        queryKey: scenariosKey(orgId, agentId),
      });
    },
    // Shown translated in the dialog; skips the default raw-message toast.
    onError: () => undefined,
  });

  const scenarios = scenariosQuery.data;
  const overview = runsQuery.data;

  if (
    (scenariosQuery.isError && !scenarios) ||
    (runsQuery.isError && !overview)
  ) {
    return (
      <LoadErrorRow
        title={t("agents.evals.loadError")}
        fix={errorText(scenariosQuery.error ?? runsQuery.error)}
        retryLabel={t("agents.retry")}
        onRetry={() =>
          Promise.all([scenariosQuery.refetch(), runsQuery.refetch()])
        }
      />
    );
  }
  if (!scenarios || !overview || managePermission.isLoading) {
    return (
      <div className="max-w-180">
        <AgentPageSkeleton />
      </div>
    );
  }

  const isFull = scenarios.length >= MAX_EVAL_SCENARIOS;
  const isRunning = isRunActive(latestRun) || start.isPending;
  const isEmpty = scenarios.length === 0;
  const latest = detailOf(latestQuery.data, latestRun?.id);
  const shown = detailOf(shownQuery.data, shownRun?.id);
  const runItems = finishedRuns.map((run) => ({
    value: run.id,
    label: `${t("agents.review.version", { number: run.versionNumber })} · ${formatDateTime(run.createdAt, i18n.language)}`,
  }));

  return (
    <SettingsForm>
      <section
        aria-labelledby="eval-title"
        className="flex min-w-0 flex-col gap-4"
      >
        <ListHeader
          id="eval-title"
          title={t("agents.evals.title")}
          description={t(
            canManage ? "agents.evals.description" : "agents.evals.readOnly",
          )}
        >
          {canManage && !isEmpty && (
            <div className="flex gap-2 max-sm:w-full max-sm:*:flex-1">
              <Button
                id={ADD_ID}
                type="button"
                variant="outline"
                size="sm"
                disabled={isFull}
                onClick={() => setIsPicking(true)}
              >
                <Icons.Plus aria-hidden />
                {t("agents.evals.scenarios.new")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={publishWaiting ? "outline" : "default"}
                disabled={isRunning}
                onClick={() => start.mutate()}
              >
                {isRunning && <Spinner aria-hidden />}
                {isRunning
                  ? t("agents.evals.run.running")
                  : t("agents.evals.run.start")}
              </Button>
            </div>
          )}
        </ListHeader>
        {canManage && isFull && (
          <p className="text-muted-foreground text-sm">
            {t("agents.evals.scenarios.limit", { max: MAX_EVAL_SCENARIOS })}
          </p>
        )}

        {latestRun && (
          <p className="flex flex-wrap items-center gap-x-4 text-sm">
            <RunLine run={latestRun} results={latest?.results} />
            {isRunActive(latestRun) ? null : (
              <a
                href="#eval-latest-title"
                className="text-primary inline-flex min-h-7 items-center underline underline-offset-4 max-md:min-h-11"
              >
                {t("agents.evals.seeResults")}
              </a>
            )}
          </p>
        )}

        {isEmpty ? (
          <EmptyState
            icon={<Icons.MessagesSquare />}
            title={t("agents.evals.scenarios.emptyTitle")}
            description={t("agents.evals.scenarios.emptyDescription")}
          >
            {canManage ? (
              <Button
                id={ADD_ID}
                type="button"
                variant={publishWaiting ? "outline" : "default"}
                onClick={() => setIsPicking(true)}
              >
                {t("agents.evals.choose")}
              </Button>
            ) : null}
          </EmptyState>
        ) : (
          <CustomerList
            customers={scenarios}
            results={latest?.results ?? []}
            isRunning={isRunning}
            canManage={canManage}
            onEdit={(customer) =>
              sheet.show({
                scenarioId: customer.id,
                returnTo: customerRowId(customer.id),
                draft: draftFromScenario(customer),
              })
            }
            onDelete={(customer) => {
              remove.reset();
              setDeleting(customer);
              setIsAsking(true);
            }}
          />
        )}

        {(!isEmpty || overview.blockPublishOnFailedEval) && (
          <PublishGate
            overview={overview}
            canChange={gatePermission.allowed}
            isOwnerOnly={!gatePermission.isLoading && !gatePermission.allowed}
            isPending={gate.isPending}
            onChange={(blocked) => gate.mutate(blocked)}
          />
        )}
      </section>

      {shownRun && (
        <section
          aria-labelledby="eval-latest-title"
          className="flex min-w-0 flex-col gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3
              id="eval-latest-title"
              tabIndex={-1}
              className="font-heading scroll-mt-24 text-base font-semibold"
            >
              {t("agents.evals.run.latestTitle")}
            </h3>
            {runItems.length > 1 && (
              <Select
                items={runItems}
                value={shownRun.id}
                onValueChange={(next) => setChosenRunId(String(next))}
              >
                <SelectTrigger
                  aria-label={t("agents.evals.run.historyTitle")}
                  className="max-sm:w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  {runItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {shownRun.id !== latestRun?.id && (
            <RunLine run={shownRun} results={shown?.results} />
          )}
          {shownRun.simulator === "fake" && (
            <p className="text-muted-foreground text-sm">
              {t("agents.evals.run.offlineNote")}
            </p>
          )}
          {shown?.feedbackComparison && (
            <FeedbackComparisonCard
              comparison={shown.feedbackComparison}
              liveVersion={liveVersion}
            />
          )}
          {shown && shown.results.length > 0 && (
            <RunResults results={shown.results} canRun={canManage} />
          )}
          {shownQuery.isError && !shown && (
            <LoadErrorRow
              title={t("agents.evals.loadError")}
              fix={errorText(shownQuery.error)}
              retryLabel={t("agents.retry")}
              onRetry={() => shownQuery.refetch()}
            />
          )}
        </section>
      )}

      <CustomerPicker
        open={isPicking}
        onClose={() => setIsPicking(false)}
        onPick={(draft) => {
          setIsPicking(false);
          sheet.show({ returnTo: ADD_ID, draft });
        }}
      />
      {sheet.value && (
        <ScenarioFormSheet
          key={sheet.key}
          open={sheet.isOpen}
          returnTo={sheet.value.returnTo}
          orgId={orgId}
          agentId={agentId}
          scenarioId={sheet.value.scenarioId}
          initialDraft={sheet.value.draft}
          onClose={sheet.hide}
        />
      )}
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setIsAsking}
        title={t("agents.evals.delete.title", {
          name: isolate(deleting?.name ?? ""),
        })}
        description={t("agents.evals.delete.description")}
        confirmLabel={t("common:delete")}
        destructive
        keepOpen
        pending={remove.isPending}
        error={remove.error ? errorText(remove.error) : null}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      />
    </SettingsForm>
  );
}
