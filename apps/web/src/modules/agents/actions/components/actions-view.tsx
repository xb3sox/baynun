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
  actionsKey,
  deleteAction,
  fetchActions,
  fetchSecrets,
  invocationsKey,
  isForbiddenError,
  secretsKey,
  setActionEnabled,
} from "../lib/actions-api";
import { ActionCalls } from "./action-calls";
import { ActionFormDialog } from "./action-form-dialog";
import { ActionTestDialog } from "./action-test-dialog";
import { VaultSecrets } from "./vault-secrets";
import { WebSearchCard } from "./web-search-card";

import type { AgentAction } from "../lib/actions-api";

/**
 * The agent's HTTP actions: endpoints it may call, each with typed inputs,
 * an optional vault secret, and a read/write risk level. Write actions always
 * wait for a person to confirm. Members without `agent:tools` (like the API)
 * see everything read-only.
 */
export function ActionsView({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const orgId = activeOrganization?.id ?? "";
  const orgSlug = activeOrganization?.slug ?? "";
  const [isFormOpen, setFormOpen] = useState(false);
  const [testing, setTesting] = useState<AgentAction | null>(null);
  const [deleting, setDeleting] = useState<AgentAction | null>(null);
  const permission = usePermission({ agent: ["tools"] });
  const canManage = permission.allowed;

  const actionsQuery = useQuery({
    queryKey: actionsKey(orgId, agentId),
    queryFn: () => fetchActions(orgId, agentId),
    enabled: !!orgId,
  });
  const secretsQuery = useQuery({
    queryKey: secretsKey(orgId),
    queryFn: () => fetchSecrets(orgId),
    // The vault needs `agent:tools`; others would only get a 403.
    enabled: !!orgId && canManage,
  });
  const isSecretsForbidden =
    (!permission.isLoading && !canManage) ||
    isForbiddenError(secretsQuery.error);

  const refreshActions = () =>
    queryClient.invalidateQueries({ queryKey: actionsKey(orgId, agentId) });

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      setActionEnabled(orgId, agentId, id, enabled),
    onSuccess: refreshActions,
    onError: (error) => toast.add({ title: errorText(error), type: "error" }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteAction(orgId, agentId, id),
    onSuccess: async () => {
      toast.add({ title: t("agents.actions.delete.done"), type: "success" });
      setDeleting(null);
      // Deleting an action cascade-deletes its calls.
      await Promise.all([
        refreshActions(),
        queryClient.invalidateQueries({
          queryKey: invocationsKey(orgId, agentId),
        }),
      ]);
    },
    onError: (error) => toast.add({ title: errorText(error), type: "error" }),
  });

  if (!orgId || actionsQuery.isPending) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }

  if (actionsQuery.isError) {
    return (
      <LoadErrorRow
        title={t("agents.actions.loadError")}
        fix={errorText(actionsQuery.error)}
        retryLabel={t("agents.retry")}
        onRetry={() => void actionsQuery.refetch()}
      />
    );
  }

  const actions = actionsQuery.data;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold">{t("agents.actions.title")}</h2>
          <p className="text-muted-foreground text-sm">
            {t("agents.actions.description")}
          </p>
          {!permission.isLoading && !canManage && (
            <p className="text-muted-foreground flex items-center gap-1.5 text-sm">
              <Icons.Lock aria-hidden className="size-3.5 shrink-0" />
              {t("agents.actions.readOnly")}
            </p>
          )}
        </div>
        {canManage && (
          <Button
            className="w-full sm:w-auto"
            onClick={() => setFormOpen(true)}
          >
            <Icons.Plus />
            {t("agents.actions.new")}
          </Button>
        )}
      </div>

      {actions.length === 0 ? (
        <div className="bg-card flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-10 text-center">
          <Icons.Webhook aria-hidden className="text-muted-foreground size-6" />
          <p className="font-medium">{t("agents.actions.emptyTitle")}</p>
          <p className="text-muted-foreground max-w-md text-sm">
            {t("agents.actions.emptyDescription")}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {actions.map((action) => (
            <li
              key={action.id}
              className="bg-card flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <bdi dir="auto" className="font-medium">
                    {action.displayName}
                  </bdi>
                  <Badge
                    variant={
                      action.riskLevel === "mutation"
                        ? "destructive"
                        : "outline"
                    }
                  >
                    {action.riskLevel === "mutation" && (
                      <Icons.Lock aria-hidden />
                    )}
                    {t(`agents.actions.risk.${action.riskLevel}`)}
                  </Badge>
                </div>
                <p
                  dir="ltr"
                  className="text-muted-foreground truncate text-start font-mono text-xs"
                >
                  {action.config.method} {action.config.urlTemplate}
                </p>
              </div>
              {canManage ? (
                <div className="flex shrink-0 items-center gap-2">
                  <Switch
                    checked={action.enabled}
                    disabled={toggle.isPending}
                    aria-label={t("agents.actions.enabled", {
                      name: action.displayName,
                    })}
                    onCheckedChange={(enabled) =>
                      toggle.mutate({ id: action.id, enabled })
                    }
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!action.enabled}
                    onClick={() => setTesting(action)}
                  >
                    <Icons.SendHorizontal
                      aria-hidden
                      className="rtl:-scale-x-100"
                    />
                    {t("agents.actions.test.open")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("agents.actions.delete.label", {
                      name: action.displayName,
                    })}
                    onClick={() => setDeleting(action)}
                  >
                    <Icons.Trash />
                  </Button>
                </div>
              ) : (
                <Badge
                  className="shrink-0 self-start sm:self-center"
                  variant={action.enabled ? "success" : "outline"}
                >
                  {t(`agents.actions.state.${action.enabled ? "on" : "off"}`)}
                </Badge>
              )}
            </li>
          ))}
        </ul>
      )}

      <WebSearchCard
        orgId={orgId}
        agentId={agentId}
        canManage={!permission.isLoading && canManage}
      />

      <VaultSecrets
        orgId={orgId}
        secrets={secretsQuery.data ?? []}
        isLoading={
          !isSecretsForbidden &&
          (permission.isLoading || secretsQuery.isPending)
        }
        isForbidden={isSecretsForbidden}
        loadError={isSecretsForbidden ? null : secretsQuery.error}
        onRetry={() => void secretsQuery.refetch()}
      />

      <ActionCalls
        orgId={orgId}
        orgSlug={orgSlug}
        agentId={agentId}
        actions={actions}
        canDecide={canManage}
      />

      {canManage && (
        <>
          <ActionFormDialog
            orgId={orgId}
            agentId={agentId}
            secrets={secretsQuery.data ?? []}
            open={isFormOpen}
            onOpenChange={setFormOpen}
          />
          <ActionTestDialog
            orgId={orgId}
            agentId={agentId}
            action={testing}
            onClose={() => setTesting(null)}
          />
        </>
      )}
      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("agents.actions.delete.title")}</DialogTitle>
            <DialogDescription>
              {t("agents.actions.delete.description")}{" "}
              <bdi dir="auto" className="text-foreground font-medium">
                {deleting?.displayName}
              </bdi>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={remove.isPending}
              onClick={() => setDeleting(null)}
            >
              {t("agents.actions.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => deleting && remove.mutate(deleting.id)}
            >
              {remove.isPending && <Spinner aria-hidden />}
              {t("agents.actions.delete.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
