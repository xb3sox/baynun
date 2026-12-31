"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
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
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";

import { actionsKey, fetchActions } from "../actions/lib/actions-api";
import { useApiErrorText } from "../hooks/use-api-error-text";
import { ApiError } from "../lib/api-error";
import { BehaviourCard } from "./behaviour-card";
import {
  moveStep,
  PROCEDURE_NAME_MAX_LENGTH,
  PROCEDURE_STEP_MAX_LENGTH,
  PROCEDURE_STEPS_MAX,
  PROCEDURE_TRIGGER_MAX_LENGTH,
  PROCEDURES_MAX,
  removeProcedure,
  toProcedureDraft,
  upsertProcedure,
  validateProcedureDraft,
} from "./procedures";
import { useSaveBehaviour } from "./use-save-behaviour";

import type { AgentAction } from "../actions/lib/actions-api";
import type {
  ProcedureDraft,
  ProcedureDraftErrors,
  ProcedurePayload,
  SavedProcedure,
} from "./procedures";

const ID = "behaviour-procedures";
const NO_TOOL = "__none__";

/**
 * Procedures (issue #476): step-by-step playbooks the agent follows when a
 * conversation matches. Each save is a new draft version; publishing the
 * agent makes it live, like the instructions.
 */
export function ProceduresEditor({
  orgId,
  agentId,
  saved,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  saved: SavedProcedure[];
  canEdit: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const dialogKey = useRef(0);
  const [editing, setEditing] = useState<{
    key: number;
    draft: ProcedureDraft;
  } | null>(null);
  const [deleting, setDeleting] = useState<SavedProcedure | null>(null);
  const actionsQuery = useQuery({
    queryKey: actionsKey(orgId, agentId),
    queryFn: () => fetchActions(orgId, agentId),
    enabled: !!orgId,
  });
  const actions = actionsQuery.data ?? [];
  // Only enabled actions run in chat; any other shows as unavailable.
  const actionName = new Map(
    actions.filter((a) => a.enabled).map((a) => [a.id, a.displayName]),
  );
  // The dialog needs the actions to offer them and to check saved steps.
  const isLoadingActions = actionsQuery.isPending;
  const mutation = useSaveBehaviour({
    orgId,
    agentId,
    savedTitle: t("agents.behaviour.procedures.saved"),
  });

  const open = (procedure?: SavedProcedure) => {
    mutation.reset();
    dialogKey.current += 1;
    setEditing({ key: dialogKey.current, draft: toProcedureDraft(procedure) });
  };
  const save = (procedures: ProcedurePayload[], onDone: () => void) =>
    mutation.mutate({ procedures }, { onSuccess: onDone });

  return (
    <BehaviourCard
      id={ID}
      title={t("agents.behaviour.procedures.title")}
      description={t("agents.behaviour.procedures.description")}
      needsPublish
    >
      <div className="flex flex-col gap-4">
        {saved.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("agents.behaviour.procedures.empty")}
          </p>
        ) : (
          <ul aria-labelledby={`${ID}-title`} className="flex flex-col gap-2">
            {saved.map((procedure) => (
              <li
                key={procedure.id}
                className="bg-muted/60 flex flex-col gap-2 rounded-lg p-3 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <bdi dir="auto" className="font-medium">
                    {procedure.name}
                  </bdi>
                  <p dir="auto" className="text-muted-foreground text-sm">
                    {procedure.trigger}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">
                      {t("agents.behaviour.procedures.stepCount", {
                        count: procedure.steps.length,
                      })}
                    </Badge>
                    {procedure.steps.flatMap((step, index) =>
                      step.toolId && !isLoadingActions ? (
                        <Badge key={index} variant="secondary">
                          <Icons.Webhook aria-hidden />
                          <bdi dir="auto">
                            {actionName.get(step.toolId) ??
                              t("agents.behaviour.procedures.toolUnavailable")}
                          </bdi>
                        </Badge>
                      ) : (
                        []
                      ),
                    )}
                  </div>
                </div>
                {canEdit && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={t("agents.behaviour.procedures.edit", {
                        name: procedure.name,
                      })}
                      disabled={isLoadingActions}
                      onClick={() => open(procedure)}
                    >
                      <Icons.Pencil aria-hidden />
                      {t("agents.behaviour.procedures.editShort")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("agents.behaviour.procedures.delete", {
                        name: procedure.name,
                      })}
                      onClick={() => {
                        mutation.reset();
                        setDeleting(procedure);
                      }}
                    >
                      <Icons.Trash aria-hidden />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {canEdit ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            disabled={isLoadingActions || saved.length >= PROCEDURES_MAX}
            onClick={() => open()}
          >
            <Icons.Plus aria-hidden />
            {t("agents.behaviour.procedures.add")}
          </Button>
        ) : (
          <p className="text-muted-foreground text-xs">
            {t("agents.behaviour.readOnly")}
          </p>
        )}
      </div>

      {editing && (
        <ProcedureDialog
          key={editing.key}
          initial={editing.draft}
          actions={actions}
          pending={mutation.isPending}
          error={mutation.error}
          onCancel={() => setEditing(null)}
          onSave={(procedure) =>
            save(upsertProcedure(saved, procedure), () => setEditing(null))
          }
        />
      )}

      <Dialog
        open={deleting !== null}
        onOpenChange={(isOpen) => !isOpen && setDeleting(null)}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>
              {t("agents.behaviour.procedures.deleteTitle")}
            </DialogTitle>
            <DialogDescription>
              {t("agents.behaviour.procedures.deleteDescription")}{" "}
              <bdi dir="auto" className="text-foreground font-medium">
                {deleting?.name}
              </bdi>
            </DialogDescription>
          </DialogHeader>
          {deleting && mutation.error ? (
            <SaveError error={mutation.error} />
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={mutation.isPending}
              onClick={() => setDeleting(null)}
            >
              {t("agents.behaviour.procedures.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={mutation.isPending}
              onClick={() =>
                deleting &&
                save(removeProcedure(saved, deleting.id), () =>
                  setDeleting(null),
                )
              }
            >
              {mutation.isPending && <Spinner aria-hidden />}
              {t("agents.behaviour.procedures.deleteConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </BehaviourCard>
  );
}

/** Create or edit one procedure: name, trigger and ordered steps. */
function ProcedureDialog({
  initial,
  actions,
  pending,
  error,
  onCancel,
  onSave,
}: {
  initial: ProcedureDraft;
  actions: AgentAction[];
  pending: boolean;
  error: unknown;
  onCancel: () => void;
  onSave: (procedure: ProcedurePayload) => void;
}) {
  const { t } = useTranslation("dashboard");
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<ProcedureDraftErrors | null>(null);
  const nextKey = useRef(initial.steps.length);
  const enabled = actions.filter((action) => action.enabled);
  const toolItems = [
    { value: NO_TOOL, label: t("agents.behaviour.procedures.noTool") },
    ...enabled.map((action) => ({
      value: action.id,
      label: action.displayName,
    })),
  ];

  const update = (patch: Partial<ProcedureDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors(null);
  };
  const updateStep = (
    key: number,
    patch: Partial<ProcedureDraft["steps"][number]>,
  ) =>
    update({
      steps: draft.steps.map((step) =>
        step.key === key ? { ...step, ...patch } : step,
      ),
    });
  const textError = (error: "required" | "tooLong" | undefined, max: number) =>
    error === "tooLong"
      ? t("agents.behaviour.procedures.errors.tooLong", { max })
      : t("agents.behaviour.procedures.errors.required");

  return (
    <Dialog open onOpenChange={(isOpen) => !isOpen && !pending && onCancel()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {initial.id
              ? t("agents.behaviour.procedures.editTitle")
              : t("agents.behaviour.procedures.newTitle")}
          </DialogTitle>
          <DialogDescription>
            {t("agents.behaviour.procedures.dialogDescription")}
          </DialogDescription>
        </DialogHeader>
        <form
          id={`${ID}-form`}
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (pending) return;
            const result = validateProcedureDraft(
              draft,
              new Set(enabled.map((action) => action.id)),
            );
            if (!result.ok) {
              setErrors(result.errors);
              return;
            }
            onSave(result.procedure);
          }}
        >
          <Field data-invalid={!!errors?.name}>
            <FieldLabel htmlFor={`${ID}-name`}>
              {t("agents.behaviour.procedures.nameLabel")}
            </FieldLabel>
            <Input
              id={`${ID}-name`}
              dir="auto"
              maxLength={PROCEDURE_NAME_MAX_LENGTH}
              value={draft.name}
              placeholder={t("agents.behaviour.procedures.namePlaceholder")}
              aria-invalid={!!errors?.name}
              onChange={(event) => update({ name: event.target.value })}
            />
            {errors?.name && (
              <FieldError>
                {textError(errors.name, PROCEDURE_NAME_MAX_LENGTH)}
              </FieldError>
            )}
          </Field>

          <Field data-invalid={!!errors?.trigger}>
            <FieldLabel htmlFor={`${ID}-trigger`}>
              {t("agents.behaviour.procedures.triggerLabel")}
            </FieldLabel>
            <Textarea
              id={`${ID}-trigger`}
              dir="auto"
              rows={2}
              maxLength={PROCEDURE_TRIGGER_MAX_LENGTH}
              value={draft.trigger}
              placeholder={t("agents.behaviour.procedures.triggerPlaceholder")}
              aria-invalid={!!errors?.trigger}
              onChange={(event) => update({ trigger: event.target.value })}
            />
            <FieldDescription>
              {t("agents.behaviour.procedures.triggerHint")}
            </FieldDescription>
            {errors?.trigger && (
              <FieldError>
                {textError(errors.trigger, PROCEDURE_TRIGGER_MAX_LENGTH)}
              </FieldError>
            )}
          </Field>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-sm font-medium">
              {t("agents.behaviour.procedures.stepsLegend")}
            </legend>
            <ol className="flex flex-col gap-3">
              {draft.steps.map((step, index) => {
                const number = index + 1;
                const stepError = errors?.steps[index] ?? null;
                const errorId = `${ID}-step-${step.key}-error`;
                // A saved action that is now off or deleted still shows.
                const items =
                  step.toolId &&
                  !toolItems.some((item) => item.value === step.toolId)
                    ? [
                        ...toolItems,
                        {
                          value: step.toolId,
                          label: t(
                            "agents.behaviour.procedures.toolUnavailable",
                          ),
                        },
                      ]
                    : toolItems;
                return (
                  <li
                    key={step.key}
                    className="flex flex-col gap-2 rounded-lg border p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">
                        {t("agents.behaviour.procedures.stepLabel", { number })}
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={index === 0}
                          aria-label={t("agents.behaviour.procedures.moveUp", {
                            number,
                          })}
                          onClick={() =>
                            update({ steps: moveStep(draft.steps, index, -1) })
                          }
                        >
                          <Icons.ArrowUp aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={index === draft.steps.length - 1}
                          aria-label={t(
                            "agents.behaviour.procedures.moveDown",
                            { number },
                          )}
                          onClick={() =>
                            update({ steps: moveStep(draft.steps, index, 1) })
                          }
                        >
                          <Icons.ArrowDown aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t(
                            "agents.behaviour.procedures.removeStep",
                            { number },
                          )}
                          onClick={() =>
                            update({
                              steps: draft.steps.filter(
                                (item) => item.key !== step.key,
                              ),
                            })
                          }
                        >
                          <Icons.Trash aria-hidden />
                        </Button>
                      </div>
                    </div>
                    <Textarea
                      dir="auto"
                      rows={2}
                      maxLength={PROCEDURE_STEP_MAX_LENGTH}
                      value={step.instruction}
                      aria-label={t(
                        "agents.behaviour.procedures.stepInstruction",
                        { number },
                      )}
                      aria-invalid={
                        stepError === "required" || stepError === "tooLong"
                      }
                      aria-describedby={stepError ? errorId : undefined}
                      placeholder={t(
                        "agents.behaviour.procedures.stepPlaceholder",
                      )}
                      onChange={(event) =>
                        updateStep(step.key, {
                          instruction: event.target.value,
                        })
                      }
                    />
                    <Select
                      items={items}
                      value={step.toolId || NO_TOOL}
                      onValueChange={(next) =>
                        updateStep(step.key, {
                          toolId:
                            typeof next === "string" && next !== NO_TOOL
                              ? next
                              : "",
                        })
                      }
                    >
                      <SelectTrigger
                        className="w-full sm:w-72"
                        aria-label={t("agents.behaviour.procedures.toolLabel", {
                          number,
                        })}
                        aria-invalid={stepError === "toolUnavailable"}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent align="start">
                        {items.map((item) => (
                          <SelectItem key={item.value} value={item.value}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {stepError && (
                      <FieldError id={errorId}>
                        {stepError === "toolUnavailable"
                          ? t(
                              "agents.behaviour.procedures.errors.toolUnavailable",
                            )
                          : textError(stepError, PROCEDURE_STEP_MAX_LENGTH)}
                      </FieldError>
                    )}
                  </li>
                );
              })}
            </ol>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-fit"
              disabled={draft.steps.length >= PROCEDURE_STEPS_MAX}
              onClick={() =>
                update({
                  steps: [
                    ...draft.steps,
                    { key: nextKey.current++, instruction: "", toolId: "" },
                  ],
                })
              }
            >
              <Icons.Plus aria-hidden />
              {t("agents.behaviour.procedures.addStep")}
            </Button>
            <FieldDescription>
              {t("agents.behaviour.procedures.stepsHint", {
                max: PROCEDURE_STEPS_MAX,
              })}
            </FieldDescription>
            {errors?.noSteps && (
              <FieldError>
                {t("agents.behaviour.procedures.errors.noSteps")}
              </FieldError>
            )}
          </fieldset>
          {error ? <SaveError error={error} /> : null}
        </form>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onCancel}>
            {t("agents.behaviour.procedures.cancel")}
          </Button>
          <Button type="submit" form={`${ID}-form`} disabled={pending}>
            {pending && <Spinner aria-hidden />}
            {pending
              ? t("agents.behaviour.saving")
              : t("agents.behaviour.procedures.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SaveError({ error }: { error: unknown }) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  return (
    <Alert variant="destructive">
      <Icons.TriangleAlert />
      <AlertDescription>
        {error instanceof ApiError &&
        error.code === "agent.procedure_tool_unavailable"
          ? t("agents.behaviour.procedures.errors.toolUnavailable")
          : errorText(error)}
      </AlertDescription>
    </Alert>
  );
}
