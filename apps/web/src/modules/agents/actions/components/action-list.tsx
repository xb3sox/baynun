"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { RowMenu } from "~/modules/common/records/row-menu";
import { LtrValue } from "~/modules/common/records/values";

import { OneLine } from "../../behaviour/one-line";
import { useApiErrorText } from "../../hooks/use-api-error-text";
import { actionHost } from "../lib/action-host";
import { actionsKey, setActionEnabled } from "../lib/actions-api";

import type { AgentAction } from "../lib/actions-api";

/** Id of an action's name, where its sheet comes back to. */
export const actionRowId = (id: string) => `action-${id}`;

/** The agent's actions: what each does, where it goes, and its switch. */
export function ActionList({
  orgId,
  agentId,
  actions,
  canManage,
  onEdit,
  onTest,
  onDelete,
}: {
  orgId: string;
  agentId: string;
  actions: AgentAction[];
  canManage: boolean;
  onEdit: (action: AgentAction) => void;
  onTest: (action: AgentAction) => void;
  onDelete: (action: AgentAction) => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);

  return (
    <RecordList
      aria-label={t("agents.actions.title")}
      columns="minmax(0,1.3fr) 8rem minmax(0,1fr) 5rem"
      headers={[
        t("agents.actions.columns.name"),
        t("agents.actions.columns.type"),
        t("agents.actions.columns.host"),
        t("agents.actions.columns.on"),
      ]}
    >
      {actions.map((action) => (
        <RecordRow key={action.id}>
          <div className="min-w-0">
            {canManage ? (
              <RecordLink
                // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the link writes the name into it
                render={<button type="button" id={actionRowId(action.id)} />}
                onClick={() => onEdit(action)}
              >
                <OneLine>{action.displayName}</OneLine>
              </RecordLink>
            ) : (
              <OneLine className="font-medium">{action.displayName}</OneLine>
            )}
          </div>
          <RecordCell
            label={t("agents.actions.columns.type")}
            phone="below"
            className="flex items-center gap-1.5"
          >
            {action.riskLevel === "mutation" ? (
              <Icons.Lock aria-hidden className="size-3.5 shrink-0" />
            ) : null}
            {t(`agents.actions.risk.${action.riskLevel}`)}
          </RecordCell>
          <RecordCell
            label={t("agents.actions.columns.host")}
            phone="below"
            className="flex"
          >
            <LtrValue className="truncate">{actionHost(action)}</LtrValue>
          </RecordCell>
          {canManage ? (
            <RecordActions className="md:justify-between">
              <ActionSwitch orgId={orgId} agentId={agentId} action={action} />
              <RowMenu name={action.displayName}>
                <DropdownMenuItem onClick={() => onEdit(action)}>
                  <Icons.Pencil aria-hidden />
                  {t("common:edit")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!action.enabled}
                  onClick={() => onTest(action)}
                >
                  <Icons.Play aria-hidden className="rtl:-scale-x-100" />
                  {t(
                    action.enabled
                      ? "agents.actions.test.open"
                      : "agents.actions.testNeedsOn",
                  )}
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => onDelete(action)}
                >
                  <Icons.Trash aria-hidden />
                  {t("common:delete")}
                </DropdownMenuItem>
              </RowMenu>
            </RecordActions>
          ) : (
            <RecordCell phone="end">
              <StatusDot tone={action.enabled ? "success" : "neutral"}>
                {t(`agents.actions.state.${action.enabled ? "on" : "off"}`)}
              </StatusDot>
            </RecordCell>
          )}
        </RecordRow>
      ))}
    </RecordList>
  );
}

/** Saves by itself, and goes back when that fails. */
function ActionSwitch({
  orgId,
  agentId,
  action,
}: {
  orgId: string;
  agentId: string;
  action: AgentAction;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      setActionEnabled(orgId, agentId, action.id, enabled),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: actionsKey(orgId, agentId) }),
    onError: (error) => toast.add({ title: errorText(error), type: "error" }),
  });
  return (
    <Switch
      checked={toggle.isPending ? toggle.variables : action.enabled}
      aria-label={t("agents.actions.enabled", { name: action.displayName })}
      onCheckedChange={(enabled) => {
        if (!toggle.isPending) toggle.mutate(enabled);
      }}
    />
  );
}
