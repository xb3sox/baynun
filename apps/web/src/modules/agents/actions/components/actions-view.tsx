"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { AppliesTag } from "~/modules/common/forms/applies-tag";
import { SettingsForm } from "~/modules/common/layout/dashboard/settings-card";
import { isolate } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { BehaviourSection } from "../../behaviour/behaviour-section";
import { ListHeader } from "../../behaviour/list-header";
import { useSheet } from "../../behaviour/use-sheet";
import { AgentPageSkeleton } from "../../components/agent-page-skeleton";
import { useAgentWorkspace } from "../../hooks/use-agent-workspace";
import { useApiErrorText } from "../../hooks/use-api-error-text";
import {
  actionsKey,
  deleteAction,
  fetchActions,
  fetchInvocations,
  fetchSecrets,
  invocationsKey,
  secretsKey,
} from "../lib/actions-api";
import { ActionList, actionRowId } from "./action-list";
import { ActionSheet } from "./action-sheet";
import { ActionTestDialog } from "./action-test-dialog";
import { KeysSheet } from "./keys-sheet";
import { PendingCalls } from "./pending-calls";
import { RecentCalls } from "./recent-calls";
import { WebSearchCard } from "./web-search-card";

import type { AgentAction } from "../lib/actions-api";

const NEW_ID = "new-action";

/**
 * The agent's HTTP actions: endpoints it may call, each with typed inputs,
 * an optional vault secret, and a read/write risk level. Write actions always
 * wait for a person to confirm. Members without `agent:tools` (like the API)
 * see everything read-only, and the vault is never asked for them.
 */
export function ActionsView({ agentId }: { agentId: string }) {
  const { t } = useTranslation(["dashboard", "common"]);
  const { activeOrganization } = useActiveOrganization();
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const { publishWaiting } = useAgentWorkspace();
  const orgId = activeOrganization?.id ?? "";
  const orgSlug = activeOrganization?.slug ?? "";
  const { allowed: canManage, isLoading } = usePermission({
    agent: ["tools"],
  });
  const editing = useSheet<{ action: AgentAction | null }>();
  const testing = useSheet<AgentAction>();
  const [isKeysOpen, setIsKeysOpen] = useState(false);
  const [deleting, setDeleting] = useState<AgentAction | null>(null);
  const [isAsking, setIsAsking] = useState(false);

  const actionsQuery = useQuery({
    queryKey: actionsKey(orgId, agentId),
    queryFn: () => fetchActions(orgId, agentId),
    enabled: !!orgId,
  });
  const callsQuery = useQuery({
    queryKey: invocationsKey(orgId, agentId),
    queryFn: () => fetchInvocations(orgId, agentId),
    enabled: !!orgId,
  });
  const secretsQuery = useQuery({
    queryKey: secretsKey(orgId),
    queryFn: () => fetchSecrets(orgId),
    // The vault needs `agent:tools`; others would only get a 403.
    enabled: !!orgId && canManage,
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteAction(orgId, agentId, id),
    onSuccess: async () => {
      toast.add({ title: t("agents.actions.delete.done"), type: "success" });
      setIsAsking(false);
      // Deleting an action cascade-deletes its calls.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: actionsKey(orgId, agentId) }),
        queryClient.invalidateQueries({
          queryKey: invocationsKey(orgId, agentId),
        }),
      ]);
    },
    // Shown translated in the dialog; skips the default raw-message toast.
    onError: () => undefined,
  });

  // A failed refresh keeps the page.
  if (actionsQuery.isError && !actionsQuery.data) {
    return (
      <LoadErrorRow
        title={t("agents.actions.loadError")}
        fix={errorText(actionsQuery.error)}
        retryLabel={t("agents.retry")}
        onRetry={() => actionsQuery.refetch()}
      />
    );
  }
  // Wait for the role too, so controls never appear and go.
  if (!actionsQuery.data || isLoading)
    return (
      <div className="max-w-180">
        <AgentPageSkeleton />
      </div>
    );

  const actions = actionsQuery.data;
  const calls = callsQuery.data ?? [];
  const waiting = canManage
    ? calls.filter((call) => call.status === "pending_approval")
    : [];
  const newButton = (
    <Button
      id={NEW_ID}
      type="button"
      size="sm"
      // A request that waits for this person comes first.
      variant={publishWaiting || waiting.length > 0 ? "outline" : "default"}
      onClick={() => editing.show({ action: null })}
    >
      <Icons.Plus aria-hidden />
      {t("agents.actions.new")}
    </Button>
  );

  return (
    <SettingsForm>
      {waiting.length > 0 ? (
        <PendingCalls
          orgId={orgId}
          orgSlug={orgSlug}
          agentId={agentId}
          calls={waiting}
          actions={actions}
          isMain={!publishWaiting}
        />
      ) : null}

      <section aria-labelledby="actions-title" className="flex flex-col gap-4">
        <ListHeader
          id="actions-title"
          hasPhoneTitle={waiting.length > 0}
          title={t("agents.actions.title")}
          tag={canManage ? <AppliesTag when="saved" /> : null}
          description={t(
            canManage
              ? "agents.actions.description"
              : "agents.actions.readOnly",
          )}
        >
          {canManage ? (
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setIsKeysOpen(true)}
              >
                <Icons.Key aria-hidden />
                {t("agents.actions.secrets.title")}
              </Button>
              {actions.length > 0 ? newButton : null}
            </div>
          ) : null}
        </ListHeader>
        {actions.length > 0 ? (
          <ActionList
            orgId={orgId}
            agentId={agentId}
            actions={actions}
            canManage={canManage}
            onEdit={(action) => editing.show({ action })}
            onTest={testing.show}
            onDelete={(action) => {
              remove.reset();
              setDeleting(action);
              setIsAsking(true);
            }}
          />
        ) : (
          <EmptyState
            icon={<Icons.Webhook />}
            title={t("agents.actions.emptyTitle")}
            description={
              canManage ? t("agents.actions.emptyDescription") : undefined
            }
          >
            {canManage ? newButton : null}
          </EmptyState>
        )}
      </section>

      <WebSearchCard orgId={orgId} agentId={agentId} canManage={canManage} />

      <BehaviourSection
        id="recent-calls"
        title={t("agents.actions.calls.title")}
      >
        {callsQuery.data ? (
          <RecentCalls
            orgSlug={orgSlug}
            calls={calls.filter((call) => !waiting.includes(call))}
            actions={actions}
          />
        ) : callsQuery.isError ? (
          <LoadErrorRow
            title={t("agents.actions.calls.loadError")}
            retryLabel={t("agents.retry")}
            onRetry={() => callsQuery.refetch()}
          />
        ) : (
          <Bone className="h-24 w-full" />
        )}
      </BehaviourSection>

      {canManage ? (
        <>
          {editing.value ? (
            <ActionSheet
              key={editing.key}
              open={editing.isOpen}
              onClose={editing.hide}
              orgId={orgId}
              agentId={agentId}
              action={editing.value.action}
              secrets={secretsQuery.data}
              keysError={
                secretsQuery.isLoadingError ? secretsQuery.error : null
              }
              onRetryKeys={() => secretsQuery.refetch()}
              returnTo={
                editing.value.action
                  ? actionRowId(editing.value.action.id)
                  : NEW_ID
              }
            />
          ) : null}
          {testing.value ? (
            <ActionTestDialog
              key={`test-${testing.key}`}
              orgId={orgId}
              agentId={agentId}
              action={testing.value}
              open={testing.isOpen}
              onClose={testing.hide}
            />
          ) : null}
          <KeysSheet
            open={isKeysOpen}
            onClose={() => setIsKeysOpen(false)}
            orgId={orgId}
            actions={actions}
            secrets={secretsQuery.data}
            error={secretsQuery.error}
            onRetry={() => secretsQuery.refetch()}
          />
          <ConfirmDialog
            open={isAsking}
            onOpenChange={setIsAsking}
            title={t("agents.actions.delete.title", {
              name: isolate(deleting?.displayName ?? ""),
            })}
            description={t("agents.actions.delete.description")}
            confirmLabel={t("common:delete")}
            destructive
            keepOpen
            pending={remove.isPending}
            error={remove.error ? errorText(remove.error) : null}
            onConfirm={() => deleting && remove.mutate(deleting.id)}
          />
        </>
      ) : null}
    </SettingsForm>
  );
}
