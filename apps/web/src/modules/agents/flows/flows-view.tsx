"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@workspace/ui-web/card";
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

import { actionsKey, fetchActions } from "../actions/lib/actions-api";
import { FlowEditor } from "./flow-editor";
import { FlowSaveError } from "./flow-save-error";
import { FLOW_TEMPLATES, flowTemplate } from "./flow-templates";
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
  restoreVersion,
  saveFlows,
  versionsKey,
} from "./flows-api";

import type { TemplateTexts } from "./flow-templates";
import type { FlowDraft, SavedFlow } from "./flows";
import type { AgentVersionSummary } from "./flows-api";

const ID = "agent-flows";

/**
 * The Flows tab (issue #494): the agent's flows, starter templates, the
 * canvas editor and the version history to restore flows from.
 */
export function AgentFlowsView({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const permission = usePermission({ agent: ["update"] });
  const canEdit = permission.allowed;
  const editorKey = useRef(0);
  const [editing, setEditing] = useState<{
    key: number;
    draft: FlowDraft;
  } | null>(null);
  const [deleting, setDeleting] = useState<SavedFlow | null>(null);
  const [restoring, setRestoring] = useState<AgentVersionSummary | null>(null);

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
  });
  const restoreMutation = useMutation({
    mutationFn: (versionId: string) =>
      restoreVersion(orgId, agentId, versionId, "flows"),
    onSuccess: async () => {
      toast.add({
        title: t("agents.flows.versions.restored"),
        type: "success",
      });
      await refresh();
    },
  });

  if (flowsQuery.isError) {
    return (
      <LoadErrorRow
        title={t("agents.flows.loadError")}
        retryLabel={t("agents.retry")}
        onRetry={() => void flowsQuery.refetch()}
      />
    );
  }
  if (!flowsQuery.data || permission.isLoading || actionsQuery.isPending) {
    return <Skeleton className="h-64 w-full" />;
  }

  const saved = flowsQuery.data;
  const isFull = saved.length >= FLOWS_MAX;

  const open = (draft: FlowDraft) => {
    saveMutation.reset();
    editorKey.current += 1;
    setEditing({ key: editorKey.current, draft });
  };
  // Saved answers stay placeholders ({{name}}) in the templates' texts.
  const keep = { name: "{{name}}" };
  const templateTexts: TemplateTexts = {
    leadCapture: (key) => t(`agents.flows.templates.leadCapture.${key}`, keep),
    faqMenu: (key) => t(`agents.flows.templates.faqMenu.${key}`, keep),
    booking: (key) => t(`agents.flows.templates.booking.${key}`, keep),
  };

  if (editing) {
    return (
      <FlowEditor
        key={editing.key}
        initial={editing.draft}
        saved={saved}
        tools={tools}
        readOnly={!canEdit}
        pending={saveMutation.isPending}
        error={saveMutation.error}
        onClose={() => setEditing(null)}
        onSave={(draft) =>
          saveMutation.mutate(withFlow(saved, draft), {
            onSuccess: () => setEditing(null),
          })
        }
      />
    );
  }

  const triggerSummary = (flow: SavedFlow): string => {
    switch (flow.trigger.type) {
      case "conversation_start":
        return t("agents.flows.triggerSummary.conversation_start");
      case "keyword":
        return t("agents.flows.triggerSummary.keyword", {
          keywords: flow.trigger.keywords.join(
            i18n.dir(i18n.language) === "rtl" ? "، " : ", ",
          ),
        });
      case "button":
        return t("agents.flows.triggerSummary.button", {
          label: flow.trigger.label,
        });
    }
  };

  const toggle = (flow: SavedFlow, enabled: boolean) => {
    const next = withFlow(saved, { ...flow, enabled });
    const [problem] = flowListProblems(next);
    if (problem) {
      toast.add({
        title: t(`agents.flows.problems.${problem}`, { max: FLOWS_MAX }),
        type: "error",
      });
      return;
    }
    saveMutation.mutate(next);
  };

  return (
    <div className="flex flex-col gap-6">
      {versionsQuery.data?.flowsDraftChanged ? (
        <Alert>
          <Icons.Info />
          <AlertDescription>{t("agents.flows.draftBanner")}</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader className="gap-1 space-y-0 p-4 sm:p-5">
          <h2 id={`${ID}-title`} className="font-semibold">
            {t("agents.flows.title")}
          </h2>
          <CardDescription>{t("agents.flows.description")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 px-4 pb-4 sm:px-5 sm:pb-5">
          {saved.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("agents.flows.empty")}
            </p>
          ) : (
            <ul aria-labelledby={`${ID}-title`} className="flex flex-col gap-2">
              {saved.map((flow) => (
                <li
                  key={flow.id}
                  className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <bdi dir="auto" className="font-medium">
                      {flow.name}
                    </bdi>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={flow.enabled ? "secondary" : "outline"}>
                        {flow.enabled
                          ? t("agents.flows.state.on")
                          : t("agents.flows.state.off")}
                      </Badge>
                      <Badge variant="outline">
                        <bdi dir="auto">{triggerSummary(flow)}</bdi>
                      </Badge>
                      <Badge variant="outline">
                        {t("agents.flows.stepCount", {
                          count: flow.nodes.length,
                        })}
                      </Badge>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {canEdit && (
                      <Switch
                        checked={flow.enabled}
                        disabled={saveMutation.isPending}
                        aria-label={t("agents.flows.enabled", {
                          name: flow.name,
                        })}
                        onCheckedChange={(enabled) => toggle(flow, enabled)}
                      />
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={t("agents.flows.edit", { name: flow.name })}
                      onClick={() => open(flow)}
                    >
                      <Icons.Pencil aria-hidden />
                      {t("agents.flows.editShort")}
                    </Button>
                    {canEdit && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("agents.flows.delete", {
                          name: flow.name,
                        })}
                        onClick={() => {
                          saveMutation.reset();
                          setDeleting(flow);
                        }}
                      >
                        <Icons.Trash aria-hidden />
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {!deleting && saveMutation.error ? (
            <FlowSaveError error={saveMutation.error} />
          ) : null}
          {canEdit ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-fit"
                disabled={isFull}
                onClick={() =>
                  open(newFlowDraft(t("agents.flows.untitled"), makeFlowId))
                }
              >
                <Icons.Plus aria-hidden />
                {t("agents.flows.new")}
              </Button>
              {isFull && (
                <p className="text-muted-foreground text-xs">
                  {t("agents.flows.limit", { max: FLOWS_MAX })}
                </p>
              )}
            </>
          ) : (
            <p className="text-muted-foreground text-xs">
              {t("agents.flows.readOnly")}
            </p>
          )}
        </CardContent>
      </Card>

      {canEdit && (
        <section
          aria-labelledby={`${ID}-templates`}
          className="flex flex-col gap-3"
        >
          <h2 id={`${ID}-templates`} className="font-semibold">
            {t("agents.flows.templatesTitle")}
          </h2>
          <ul className="grid gap-3 md:grid-cols-3">
            {FLOW_TEMPLATES.map((kind) => (
              <li key={kind}>
                <Card className="h-full">
                  <CardContent className="flex h-full flex-col gap-3 p-4">
                    <h3 className="font-medium">
                      {t(`agents.flows.templates.${kind}.title`)}
                    </h3>
                    <p className="text-muted-foreground flex-1 text-sm">
                      {t(`agents.flows.templates.${kind}.description`)}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-fit"
                      disabled={isFull}
                      aria-label={`${t("agents.flows.useTemplate")}: ${t(`agents.flows.templates.${kind}.title`)}`}
                      onClick={() => open(flowTemplate(kind, templateTexts))}
                    >
                      {t("agents.flows.useTemplate")}
                    </Button>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Card>
        <CardHeader className="gap-1 space-y-0 p-4 sm:p-5">
          <h2 id={`${ID}-versions`} className="font-semibold">
            {t("agents.flows.versions.title")}
          </h2>
          <CardDescription>
            {t("agents.flows.versions.description")}
          </CardDescription>
        </CardHeader>
        <CardContent className="px-4 pb-4 sm:px-5 sm:pb-5">
          {versionsQuery.isError ? (
            <LoadErrorRow
              title={t("agents.flows.versions.loadError")}
              retryLabel={t("agents.retry")}
              onRetry={() => void versionsQuery.refetch()}
            />
          ) : !versionsQuery.data ? (
            <Skeleton className="h-24 w-full" />
          ) : versionsQuery.data.versions.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("agents.flows.versions.empty")}
            </p>
          ) : (
            <ul aria-labelledby={`${ID}-versions`} className="divide-y">
              {versionsQuery.data.versions.map((version) => (
                <li
                  key={version.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">
                      {t("agents.flows.versions.version", {
                        number: version.versionNumber,
                      })}
                    </span>
                    {version.isLive && (
                      <Badge variant="secondary">
                        {t("agents.flows.versions.live")}
                      </Badge>
                    )}
                    <span className="text-muted-foreground">
                      {t("agents.flows.versions.flowCount", {
                        count: version.flowCount,
                      })}
                    </span>
                    <time
                      dateTime={version.createdAt}
                      className="text-muted-foreground"
                    >
                      {new Date(version.createdAt).toLocaleString(
                        i18n.language,
                        {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                          numberingSystem: "latn",
                        },
                      )}
                    </time>
                  </div>
                  {canEdit && (
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={t("agents.flows.versions.restoreLabel", {
                        number: version.versionNumber,
                      })}
                      onClick={() => {
                        restoreMutation.reset();
                        setRestoring(version);
                      }}
                    >
                      <Icons.RotateCcw aria-hidden />
                      {t("agents.flows.versions.restore")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={deleting !== null}
        onOpenChange={(isOpen) => !isOpen && setDeleting(null)}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("agents.flows.deleteTitle")}</DialogTitle>
            <DialogDescription>
              {t("agents.flows.deleteDescription")}{" "}
              <bdi dir="auto" className="text-foreground font-medium">
                {deleting?.name}
              </bdi>
            </DialogDescription>
          </DialogHeader>
          {deleting && saveMutation.error ? (
            <FlowSaveError error={saveMutation.error} />
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={saveMutation.isPending}
              onClick={() => setDeleting(null)}
            >
              {t("agents.flows.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={saveMutation.isPending}
              onClick={() =>
                deleting &&
                saveMutation.mutate(
                  saved.filter((flow) => flow.id !== deleting.id),
                  { onSuccess: () => setDeleting(null) },
                )
              }
            >
              {saveMutation.isPending && <Spinner aria-hidden />}
              {t("agents.flows.deleteConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={restoring !== null}
        onOpenChange={(isOpen) => !isOpen && setRestoring(null)}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>
              {t("agents.flows.versions.restoreTitle", {
                number: restoring?.versionNumber,
              })}
            </DialogTitle>
            <DialogDescription>
              {t("agents.flows.versions.restoreDescription")}
            </DialogDescription>
          </DialogHeader>
          {restoreMutation.error ? (
            <FlowSaveError error={restoreMutation.error} />
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={restoreMutation.isPending}
              onClick={() => setRestoring(null)}
            >
              {t("agents.flows.cancel")}
            </Button>
            <Button
              disabled={restoreMutation.isPending}
              onClick={() =>
                restoring &&
                restoreMutation.mutate(restoring.id, {
                  onSuccess: () => setRestoring(null),
                })
              }
            >
              {restoreMutation.isPending && <Spinner aria-hidden />}
              {t("agents.flows.versions.restoreConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
