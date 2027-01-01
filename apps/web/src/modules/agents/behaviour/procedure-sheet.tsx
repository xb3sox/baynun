"use client";

import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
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
import { Textarea } from "@workspace/ui-web/textarea";

import { RowMenu } from "~/modules/common/records/row-menu";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { EditSheet } from "./edit-sheet";
import {
  moveStep,
  PROCEDURE_NAME_MAX_LENGTH,
  PROCEDURE_STEP_MAX_LENGTH,
  PROCEDURE_STEPS_MAX,
  PROCEDURE_TRIGGER_MAX_LENGTH,
  validateProcedureDraft,
} from "./procedures";

import type { AgentAction } from "../actions/lib/actions-api";
import type {
  ProcedureDraft,
  ProcedureDraftErrors,
  ProcedurePayload,
  ProcedureStepDraft,
  StepError,
  TextError,
} from "./procedures";

const ID = "behaviour-procedures";
const NO_TOOL = "__none__";

/** Create or edit one procedure: name, trigger and ordered steps. */
export function ProcedureSheet({
  open,
  onClose,
  initial,
  actions,
  hasActionsError,
  onRetryActions,
  isPending,
  error,
  returnTo,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  initial: ProcedureDraft;
  actions: readonly AgentAction[] | undefined;
  hasActionsError: boolean;
  onRetryActions: () => unknown;
  isPending: boolean;
  error: string | null;
  returnTo: string;
  onSave: (procedure: ProcedurePayload) => void;
}) {
  const { t } = useTranslation("dashboard");
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<ProcedureDraftErrors | null>(null);
  const nextKey = useRef(initial.steps.length);
  const running = (actions ?? []).filter((action) => action.enabled);

  const update = (patch: Partial<ProcedureDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors(null);
  };
  const submit = () => {
    const result = validateProcedureDraft(
      draft,
      // Without the list nobody knows which are off; the server checks them.
      new Set(
        actions
          ? running.map((action) => action.id)
          : draft.steps.map((step) => step.toolId),
      ),
    );
    if (result.ok) return onSave(result.procedure);
    setErrors(result.errors);
    const { name, trigger, steps } = result.errors;
    const badStep = draft.steps[steps.findIndex(Boolean)];
    const field = name
      ? `${ID}-name`
      : trigger
        ? `${ID}-trigger`
        : `${ID}-step-${badStep?.key}`;
    document.getElementById(field)?.focus();
  };

  return (
    <EditSheet
      open={open}
      onClose={onClose}
      size="lg"
      title={
        initial.id
          ? t("agents.behaviour.procedures.editTitle")
          : t("agents.behaviour.procedures.newTitle")
      }
      description={t("agents.behaviour.procedures.dialogDescription")}
      isDirty={JSON.stringify(draft) !== JSON.stringify(initial)}
      isPending={isPending}
      error={error}
      returnTo={returnTo}
      onSubmit={submit}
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
          aria-describedby={errors?.name ? `${ID}-name-error` : undefined}
          onChange={(event) => update({ name: event.target.value })}
        />
        <TextFault
          id={`${ID}-name-error`}
          error={errors?.name}
          max={PROCEDURE_NAME_MAX_LENGTH}
        />
      </Field>

      <Field data-invalid={!!errors?.trigger}>
        <FieldLabel htmlFor={`${ID}-trigger`}>
          {t("agents.behaviour.procedures.triggerLabel")}
        </FieldLabel>
        <Textarea
          id={`${ID}-trigger`}
          // Empty: the example follows the page, so its full stop stays at the end.
          dir={draft.trigger ? "auto" : undefined}
          maxLength={PROCEDURE_TRIGGER_MAX_LENGTH}
          value={draft.trigger}
          placeholder={t("agents.behaviour.procedures.triggerPlaceholder")}
          aria-invalid={!!errors?.trigger}
          aria-describedby={errors?.trigger ? `${ID}-trigger-error` : undefined}
          onChange={(event) => update({ trigger: event.target.value })}
          className="min-h-16 md:text-sm"
        />
        <TextFault
          id={`${ID}-trigger-error`}
          error={errors?.trigger}
          max={PROCEDURE_TRIGGER_MAX_LENGTH}
        />
      </Field>

      <fieldset
        className="flex min-w-0 flex-col gap-3"
        aria-describedby={`${ID}-steps-hint`}
      >
        <legend className="text-sm font-medium">
          {t("agents.behaviour.procedures.stepsLegend")}
        </legend>
        <FieldDescription id={`${ID}-steps-hint`}>
          {t("agents.behaviour.procedures.stepsHint", {
            max: PROCEDURE_STEPS_MAX,
          })}
        </FieldDescription>
        {hasActionsError ? (
          <LoadErrorRow
            title={t("agents.actions.loadError")}
            retryLabel={t("agents.retry")}
            onRetry={onRetryActions}
          />
        ) : null}
        <ol className="flex flex-col gap-4">
          {draft.steps.map((step, index) => (
            <StepRow
              key={step.key}
              step={step}
              index={index}
              count={draft.steps.length}
              running={running}
              error={errors?.steps[index] ?? null}
              onChange={(patch) =>
                update({
                  steps: draft.steps.map((item) =>
                    item.key === step.key ? { ...item, ...patch } : item,
                  ),
                })
              }
              onMove={(by) =>
                update({ steps: moveStep(draft.steps, index, by) })
              }
              onRemove={() =>
                update({
                  steps: draft.steps.filter((item) => item.key !== step.key),
                })
              }
            />
          ))}
        </ol>
        {errors?.noSteps ? (
          <FieldError>
            {t("agents.behaviour.procedures.errors.noSteps")}
          </FieldError>
        ) : null}
        {draft.steps.length < PROCEDURE_STEPS_MAX ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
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
        ) : null}
      </fieldset>
    </EditSheet>
  );
}

function StepRow({
  step,
  index,
  count,
  running,
  error,
  onChange,
  onMove,
  onRemove,
}: {
  step: ProcedureStepDraft;
  index: number;
  count: number;
  running: readonly AgentAction[];
  error: StepError | null;
  onChange: (patch: Partial<ProcedureStepDraft>) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const number = index + 1;
  const fieldId = `${ID}-step-${step.key}`;
  const errorId = `${fieldId}-error`;
  // A saved action that is now off or deleted still shows.
  const isLost =
    !!step.toolId && !running.some((action) => action.id === step.toolId);
  const items = [
    { value: NO_TOOL, label: t("agents.behaviour.procedures.noTool") },
    ...running.map((action) => ({
      value: action.id,
      label: action.displayName,
    })),
    ...(isLost
      ? [
          {
            value: step.toolId,
            label: t("agents.behaviour.procedures.toolUnavailable"),
          },
        ]
      : []),
  ];

  return (
    <li className="grid grid-cols-[1.25rem_1fr_auto] gap-x-2 gap-y-2">
      <span
        aria-hidden
        className="text-muted-foreground pt-2 text-sm tabular-nums"
      >
        {number}
      </span>
      <Textarea
        id={fieldId}
        // Empty: the example follows the page, so its full stop stays at the end.
        dir={step.instruction ? "auto" : undefined}
        maxLength={PROCEDURE_STEP_MAX_LENGTH}
        value={step.instruction}
        aria-label={t("agents.behaviour.procedures.stepInstruction", {
          number,
        })}
        aria-invalid={error === "required" || error === "tooLong"}
        aria-describedby={error ? errorId : undefined}
        placeholder={t("agents.behaviour.procedures.stepPlaceholder")}
        onChange={(event) => onChange({ instruction: event.target.value })}
        className="min-h-16 md:text-sm"
      />
      <RowMenu name={t("agents.behaviour.procedures.stepLabel", { number })}>
        {index > 0 ? (
          <DropdownMenuItem onClick={() => onMove(-1)}>
            <Icons.ArrowUp aria-hidden />
            {t("agents.behaviour.procedures.moveUp", { number })}
          </DropdownMenuItem>
        ) : null}
        {index < count - 1 ? (
          <DropdownMenuItem onClick={() => onMove(1)}>
            <Icons.ArrowDown aria-hidden />
            {t("agents.behaviour.procedures.moveDown", { number })}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem variant="destructive" onClick={onRemove}>
          <Icons.Trash aria-hidden />
          {t("agents.behaviour.procedures.removeStep", { number })}
        </DropdownMenuItem>
      </RowMenu>
      {items.length > 1 ? (
        <Select
          items={items}
          value={step.toolId || NO_TOOL}
          onValueChange={(next) =>
            onChange({ toolId: next && next !== NO_TOOL ? next : "" })
          }
        >
          <SelectTrigger
            className="col-start-2 w-full sm:w-72"
            aria-label={t("agents.behaviour.procedures.toolLabel", { number })}
            aria-invalid={error === "toolUnavailable"}
            aria-describedby={error ? errorId : undefined}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="start">
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                <bdi>{item.label}</bdi>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {error === "toolUnavailable" ? (
        <FieldError id={errorId} className="col-start-2">
          {t("agents.behaviour.procedures.errors.toolUnavailable")}
        </FieldError>
      ) : (
        <TextFault
          id={errorId}
          error={error ?? undefined}
          max={PROCEDURE_STEP_MAX_LENGTH}
          className="col-start-2"
        />
      )}
    </li>
  );
}

function TextFault({
  id,
  error,
  max,
  className,
}: {
  id: string;
  error: TextError | undefined;
  max: number;
  className?: string;
}) {
  const { t } = useTranslation("dashboard");
  if (!error) return null;
  return (
    <FieldError id={id} className={className}>
      {error === "tooLong"
        ? t("agents.behaviour.procedures.errors.tooLong", { max })
        : t("agents.behaviour.procedures.errors.required")}
    </FieldError>
  );
}
