"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { RecordActions, RecordLink } from "@workspace/ui-web/record-list";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { isolate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";

import { actionsKey, fetchActions } from "../actions/lib/actions-api";
import { BehaviourSection } from "./behaviour-section";
import { OneLine } from "./one-line";
import { ProcedureSheet } from "./procedure-sheet";
import {
  PROCEDURES_MAX,
  removeProcedure,
  toProcedureDraft,
  upsertProcedure,
} from "./procedures";
import { TwoLines } from "./two-lines";
import { useBehaviourErrorText } from "./use-behaviour-error-text";
import { useSaveBehaviour } from "./use-save-behaviour";
import { useSheet } from "./use-sheet";

import type { AgentAction } from "../actions/lib/actions-api";
import type { ProcedureDraft, SavedProcedure } from "./procedures";

const ID = "behaviour-procedures";
const ADD_ID = `${ID}-add`;
const rowId = (id: string) => `${ID}-${id}`;

/**
 * Procedures (issue #476): step-by-step playbooks the agent follows when a
 * conversation matches. Each save is a new draft version; publishing the
 * agent makes it live, like the instructions.
 */
export function ProceduresSection({
  orgId,
  agentId,
  isWaiting,
  saved,
}: {
  orgId: string;
  agentId: string;
  isWaiting: boolean;
  saved: SavedProcedure[];
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const errorText = useBehaviourErrorText();
  const sheet = useSheet<ProcedureDraft>();
  const [deleting, setDeleting] = useState<SavedProcedure | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const actionsQuery = useQuery({
    queryKey: actionsKey(orgId, agentId),
    queryFn: () => fetchActions(orgId, agentId),
    enabled: !!orgId,
  });
  const actions = actionsQuery.data;
  const mutation = useSaveBehaviour({ orgId, agentId });

  const show = (procedure?: SavedProcedure) => {
    mutation.reset();
    sheet.show(toProcedureDraft(procedure));
  };

  return (
    <BehaviourSection
      id={ID}
      title={t("agents.behaviour.procedures.title")}
      description={t("agents.behaviour.procedures.description")}
      applies="published"
      isWaiting={isWaiting}
      className="flex flex-col gap-3"
    >
      {saved.length > 0 ? (
        <ul aria-labelledby={`${ID}-title`} className="divide-y">
          {saved.map((procedure) => (
            <li
              key={procedure.id}
              className="group/row relative flex items-center gap-3 py-3 first:pt-0"
            >
              <div className="min-w-0 flex-1 text-sm">
                <RecordLink
                  // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the link writes the name into it
                  render={<button type="button" id={rowId(procedure.id)} />}
                  onClick={() => show(procedure)}
                >
                  <OneLine>{procedure.name}</OneLine>
                </RecordLink>
                <ProcedureFacts procedure={procedure} actions={actions} />
              </div>
              <RecordActions>
                <RowMenu name={procedure.name}>
                  <DropdownMenuItem onClick={() => show(procedure)}>
                    <Icons.Pencil aria-hidden />
                    {t("common:edit")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => {
                      mutation.reset();
                      setDeleting(procedure);
                      setIsAsking(true);
                    }}
                  >
                    <Icons.Trash aria-hidden />
                    {t("common:delete")}
                  </DropdownMenuItem>
                </RowMenu>
              </RecordActions>
            </li>
          ))}
        </ul>
      ) : null}
      {saved.length < PROCEDURES_MAX ? (
        <Button
          id={ADD_ID}
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() => show()}
        >
          <Icons.Plus aria-hidden />
          {t("agents.behaviour.procedures.add")}
        </Button>
      ) : null}

      {sheet.value ? (
        <ProcedureSheet
          key={sheet.key}
          open={sheet.isOpen}
          onClose={sheet.hide}
          initial={sheet.value}
          actions={actions}
          hasActionsError={actionsQuery.isError}
          onRetryActions={() => actionsQuery.refetch()}
          isPending={mutation.isPending}
          error={mutation.error && !isAsking ? errorText(mutation.error) : null}
          returnTo={sheet.value.id ? rowId(sheet.value.id) : ADD_ID}
          onSave={(procedure) =>
            mutation.mutate(
              { procedures: upsertProcedure(saved, procedure) },
              { onSuccess: sheet.hide },
            )
          }
        />
      ) : null}

      <ConfirmDialog
        open={isAsking}
        onOpenChange={setIsAsking}
        title={t("agents.behaviour.procedures.deleteTitle")}
        description={t("agents.behaviour.procedures.deleteDescription", {
          name: isolate(deleting?.name ?? ""),
        })}
        confirmLabel={t("common:delete")}
        destructive
        keepOpen
        pending={mutation.isPending}
        error={mutation.error ? errorText(mutation.error) : null}
        onConfirm={() => {
          if (!deleting) return;
          mutation.mutate(
            { procedures: removeProcedure(saved, deleting.id) },
            { onSuccess: () => setIsAsking(false) },
          );
        }}
      />
    </BehaviourSection>
  );
}

/** When it is used, how long it is, and the actions its steps run. */
export function ProcedureFacts({
  procedure,
  actions,
}: {
  procedure: SavedProcedure;
  /** Missing until loaded: nothing is called unavailable before that. */
  actions: readonly AgentAction[] | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const toolIds = [
    ...new Set(procedure.steps.flatMap((step) => step.toolId || [])),
  ];
  // Only actions that are on run in a chat.
  const running = (actions ?? []).filter(
    (action) => action.enabled && toolIds.includes(action.id),
  );
  const isBroken = !!actions && running.length < toolIds.length;

  return (
    <>
      <p className="text-muted-foreground mt-0.5">
        <TwoLines>{procedure.trigger}</TwoLines>
      </p>
      <div className="text-muted-foreground mt-0.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[0.8125rem]">
        <span>
          {t("agents.behaviour.procedures.stepCount", {
            count: procedure.steps.length,
          })}
        </span>
        {running.map((action) => (
          <bdi key={action.id} className="max-w-full truncate">
            {action.displayName}
          </bdi>
        ))}
        {isBroken ? (
          <StatusDot
            tone="danger"
            className="text-destructive text-[0.8125rem]"
          >
            {t("agents.behaviour.procedures.toolUnavailable")}
          </StatusDot>
        ) : null}
      </div>
    </>
  );
}
