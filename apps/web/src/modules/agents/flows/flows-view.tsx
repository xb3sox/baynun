"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { parseAsString, useQueryState } from "nuqs";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { AppliesTag } from "~/modules/common/forms/applies-tag";
import { SettingsForm } from "~/modules/common/layout/dashboard/settings-card";
import { isolate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { actionsKey, fetchActions } from "../actions/lib/actions-api";
import { ListHeader } from "../behaviour/list-header";
import { AgentPageSkeleton } from "../components/agent-page-skeleton";
import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import { useApiErrorText } from "../hooks/use-api-error-text";
import { FlowEditor } from "./flow-editor";
import { FlowEmpty } from "./flow-empty";
import { FlowList, flowRowId } from "./flow-list";
import { FlowNewMenu } from "./flow-new-menu";
import { useFlowProblemText } from "./flow-problem-text";
import { FlowSaveError } from "./flow-save-error";
import { FLOW_TEMPLATES, flowTemplate } from "./flow-templates";
import { FlowVersionsSheet } from "./flow-versions-sheet";
import {
  FLOWS_MAX,
  flowListProblems,
  makeFlowId,
  newFlowDraft,
  toFlowsPayload,
  withFlow,
} from "./flows";
import {
  fetchFlows,
  fetchVersions,
  flowsKey,
  saveFlows,
  versionsKey,
} from "./flows-api";

import type { TemplateTexts } from "./flow-templates";
import type { FlowDraft, SavedFlow } from "./flows";

const NEW_ID = "new-flow";

/**
 * The Flows tab (issue #494): the agent's flows, starter templates, the
 * editor and the version history to restore flows from. The open flow is in
 * the address (`?flow=`), so reload and Back work.
 */
export function AgentFlowsView({ agentId }: { agentId: string }) {
  const { t } = useTranslation(["dashboard", "common"]);
  const queryClient = useQueryClient();
  const { activeOrganization } = useActiveOrganization();
  const { publishWaiting } = useAgentWorkspace();
  const problemText = useFlowProblemText();
  const errorText = useApiErrorText();
  const orgId = activeOrganization?.id ?? "";
  const permission = usePermission({ agent: ["update"] });
  const canEdit = permission.allowed;
  const [param, setParam] = useQueryState(
    "flow",
    parseAsString.withOptions({ history: "push" }),
  );
  // The draft the editor started from; a refetch must not move it.
  const [opened, setOpened] = useState<{
    param: string;
    draft: FlowDraft | null;
  } | null>(null);
  const returnTo = useRef<string | null>(null);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [deleting, setDeleting] = useState<SavedFlow | null>(null);
  const [isAsking, setIsAsking] = useState(false);

  const flowsQuery = useQuery({
    queryKey: flowsKey(orgId, agentId),
    queryFn: () => fetchFlows(orgId, agentId),
    enabled: !!orgId,
  });
  const versionsQuery = useQuery({
    queryKey: versionsKey(orgId, agentId),
    queryFn: () => fetchVersions(orgId, agentId),
    enabled: !!orgId,
  });
  const actionsQuery = useQuery({
    queryKey: actionsKey(orgId, agentId),
    queryFn: () => fetchActions(orgId, agentId),
    enabled: !!orgId,
  });
  // Only enabled actions run in a flow (as in procedures).
  const tools = (actionsQuery.data ?? [])
    .filter((action) => action.enabled)
    .map((action) => ({ id: action.id, name: action.displayName }));

  const refresh = () =>
    Promise.all([
      // The agent's keys: flows, versions, detail and the publish button.
      queryClient.invalidateQueries({ queryKey: ["agent", orgId, agentId] }),
      queryClient.invalidateQueries({
        queryKey: ["agent-behaviour", orgId, agentId],
      }),
    ]);

  const saveMutation = useMutation({
    mutationFn: (flows: FlowDraft[]) =>
      saveFlows(orgId, agentId, toFlowsPayload(flows)),
    onSuccess: async () => {
      toast.add({ title: t("agents.flows.saved"), type: "success" });
      await refresh();
    },
    // Shown on the page; skips the default raw-message toast.
    onError: () => undefined,
  });

  const saved = flowsQuery.data;
  const isReady = !!saved && !permission.isLoading && !actionsQuery.isPending;

  const draftFor = (start: string): FlowDraft | null => {
    const found = saved?.find((flow) => flow.id === start);
    if (found) return found;
    if (!canEdit || (saved?.length ?? 0) >= FLOWS_MAX) return null;
    if (start === "new") {
      return newFlowDraft(t("agents.flows.untitled"), makeFlowId);
    }
    const kind = FLOW_TEMPLATES.find((template) => template === start);
    if (!kind) return null;
    // Saved answers stay placeholders ({{name}}) in the templates' texts.
    const keep = { name: "{{name}}" };
    const texts: TemplateTexts = {
      leadCapture: (key) =>
        t(`agents.flows.templates.leadCapture.${key}`, keep),
      faqMenu: (key) => t(`agents.flows.templates.faqMenu.${key}`, keep),
      booking: (key) => t(`agents.flows.templates.booking.${key}`, keep),
    };
    return flowTemplate(kind, texts);
  };

  // Set while rendering, so the editor never flashes the list first.
  if (isReady && param !== (opened?.param ?? null)) {
    setOpened(param ? { param, draft: draftFor(param) } : null);
  }

  const isUnknown = !!opened && opened.param === param && !opened.draft;
  const gone = t("agents.flows.notFound");
  useEffect(() => {
    if (!isUnknown) return;
    toast.add({ title: gone, type: "error" });
    void setParam(null, { history: "replace" });
  }, [isUnknown, gone, setParam]);

  // Back on the list, focus returns to what was opened.
  const isList = !param;
  useEffect(() => {
    if (!isList || !returnTo.current) return;
    document.getElementById(returnTo.current)?.focus();
    returnTo.current = null;
  }, [isList]);

  if (flowsQuery.isError && !saved) {
    return (
      <LoadErrorRow
        title={t("agents.flows.loadError")}
        fix={errorText(flowsQuery.error)}
        retryLabel={t("agents.retry")}
        onRetry={() => flowsQuery.refetch()}
      />
    );
  }
  if (!saved || !isReady) {
    return (
      <div className="max-w-180">
        <AgentPageSkeleton />
      </div>
    );
  }

  const open = (start: string) => {
    saveMutation.reset();
    returnTo.current = saved.some((flow) => flow.id === start)
      ? flowRowId(start)
      : NEW_ID;
    void setParam(start);
  };
  const close = () => void setParam(null, { history: "replace" });

  if (param) {
    if (!opened?.draft || opened.param !== param) return null;
    return (
      <FlowEditor
        key={opened.param}
        initial={opened.draft}
        saved={saved}
        tools={tools}
        readOnly={!canEdit}
        pending={saveMutation.isPending}
        error={saveMutation.error}
        onClose={close}
        onSave={(draft) =>
          saveMutation.mutate(withFlow(saved, draft), { onSuccess: close })
        }
      />
    );
  }

  const toggle = (flow: SavedFlow, enabled: boolean) => {
    const next = withFlow(saved, { ...flow, enabled });
    const [problem] = flowListProblems(next);
    if (problem) {
      toast.add({ title: problemText(problem), type: "error" });
      return;
    }
    saveMutation.mutate(next);
  };

  const isFull = saved.length >= FLOWS_MAX;
  const variant = publishWaiting ? "outline" : "default";
  const isEmpty = saved.length === 0;
  const isWaiting = !!versionsQuery.data?.flowsDraftChanged;
  // An empty list has nothing to publish, unless the last flow was deleted.
  const tag = !canEdit ? null : isWaiting ? (
    <StatusDot tone="warning">
      {t(isEmpty ? "agents.flows.deletionWaiting" : "agents.flows.draftBanner")}
    </StatusDot>
  ) : isEmpty ? null : (
    <AppliesTag when="published" />
  );

  return (
    <SettingsForm>
      <section aria-labelledby="flows-title" className="flex flex-col gap-4">
        <ListHeader
          id="flows-title"
          title={t("agents.flows.title")}
          tag={tag}
          description={t(
            canEdit ? "agents.flows.description" : "agents.flows.readOnly",
          )}
        >
          <div className="flex items-center justify-end gap-2">
            {canEdit && !isEmpty ? (
              <FlowNewMenu
                id={NEW_ID}
                variant={variant}
                disabled={isFull}
                onPick={open}
              />
            ) : null}
            <RowMenu name={t("agents.flows.title")}>
              <DropdownMenuItem onClick={() => setIsHistoryOpen(true)}>
                <Icons.ClockFading aria-hidden />
                {t("agents.flows.versions.title")}
              </DropdownMenuItem>
            </RowMenu>
          </div>
        </ListHeader>
        {canEdit && isFull ? (
          <p className="text-muted-foreground text-sm">
            {t("agents.flows.limit", { max: FLOWS_MAX })}
          </p>
        ) : null}
        {actionsQuery.isError ? (
          <StatusDot tone="warning">{t("agents.flows.actionsError")}</StatusDot>
        ) : null}
        {!deleting && saveMutation.error ? (
          <FlowSaveError error={saveMutation.error} />
        ) : null}
        {isEmpty ? (
          <FlowEmpty
            id={NEW_ID}
            variant={variant}
            canEdit={canEdit}
            onPick={open}
          />
        ) : (
          <FlowList
            flows={saved}
            canEdit={canEdit}
            pending={saveMutation.isPending}
            onOpen={(flow) => open(flow.id)}
            onToggle={toggle}
            onDelete={(flow) => {
              saveMutation.reset();
              setDeleting(flow);
              setIsAsking(true);
            }}
          />
        )}
      </section>

      <FlowVersionsSheet
        open={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        orgId={orgId}
        agentId={agentId}
        canEdit={canEdit}
        data={versionsQuery.data}
        isError={versionsQuery.isError}
        onRetry={() => versionsQuery.refetch()}
        onRestored={refresh}
      />

      <ConfirmDialog
        open={isAsking}
        onOpenChange={(isOpen) => {
          setIsAsking(isOpen);
          if (!isOpen) setDeleting(null);
        }}
        title={t("agents.flows.deleteTitle", {
          name: isolate(deleting?.name ?? ""),
        })}
        description={t("agents.flows.deleteDescription")}
        confirmLabel={t("common:delete")}
        destructive
        keepOpen
        pending={saveMutation.isPending}
        error={
          deleting && saveMutation.error ? t("agents.flows.deleteFailed") : null
        }
        onConfirm={() =>
          deleting &&
          saveMutation.mutate(
            saved.filter((flow) => flow.id !== deleting.id),
            {
              onSuccess: () => {
                setIsAsking(false);
                setDeleting(null);
              },
            },
          )
        }
      />
    </SettingsForm>
  );
}
