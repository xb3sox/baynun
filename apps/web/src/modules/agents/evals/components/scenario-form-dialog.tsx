"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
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
import { toast } from "@workspace/ui-web/toast";

import { useApiErrorText } from "../../hooks/use-api-error-text";
import {
  EVAL_DIALECTS,
  EVAL_OUTCOMES,
  MAX_EVAL_TURNS,
  saveScenario,
  scenariosKey,
  validateScenarioDraft,
} from "../lib/evals-api";

import type { ScenarioDraft, ScenarioDraftErrors } from "../lib/evals-api";

const TURN_OPTIONS = Array.from({ length: MAX_EVAL_TURNS }, (_, i) =>
  String(i + 1),
);

/** Write or edit a scenario: who the customer is, how they write, what they want. */
export function ScenarioFormDialog({
  orgId,
  agentId,
  scenarioId,
  initialDraft,
  onClose,
}: {
  orgId: string;
  agentId: string;
  /** Set when editing a stored scenario. */
  scenarioId?: string;
  initialDraft: ScenarioDraft;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const [draft, setDraft] = useState<ScenarioDraft>(initialDraft);
  const [errors, setErrors] = useState<ScenarioDraftErrors>({});

  const save = useMutation({
    mutationFn: () => saveScenario(orgId, agentId, draft, scenarioId),
    onSuccess: async () => {
      toast.add({ title: t("agents.evals.scenarios.saved"), type: "success" });
      onClose();
      await queryClient.invalidateQueries({
        queryKey: scenariosKey(orgId, agentId),
      });
    },
  });

  const update = (patch: Partial<ScenarioDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));

  const submit = () => {
    const next = validateScenarioDraft(draft);
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    save.mutate();
  };

  const dialectItems = EVAL_DIALECTS.map((dialect) => ({
    value: dialect,
    label: t(`agents.evals.dialects.${dialect}`),
  }));
  const outcomeItems = EVAL_OUTCOMES.map((outcome) => ({
    value: outcome,
    label: t(`agents.evals.outcomes.${outcome}`),
  }));
  const turnItems = TURN_OPTIONS.map((value) => ({ value, label: value }));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {scenarioId
              ? t("agents.evals.form.titleEdit")
              : t("agents.evals.form.titleNew")}
          </DialogTitle>
          <DialogDescription>
            {t("agents.evals.form.description")}
          </DialogDescription>
        </DialogHeader>
        <form
          id="eval-scenario-form"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending) submit();
          }}
        >
          <Field data-invalid={!!errors.name}>
            <FieldLabel htmlFor="eval-name">
              {t("agents.evals.form.nameLabel")}
            </FieldLabel>
            <Input
              id="eval-name"
              dir="auto"
              maxLength={100}
              value={draft.name}
              placeholder={t("agents.evals.form.namePlaceholder")}
              aria-invalid={!!errors.name}
              onChange={(event) => update({ name: event.target.value })}
            />
            {errors.name && (
              <FieldError>{t("agents.evals.form.required")}</FieldError>
            )}
          </Field>

          <Field data-invalid={!!errors.persona}>
            <FieldLabel htmlFor="eval-persona">
              {t("agents.evals.form.personaLabel")}
            </FieldLabel>
            <Textarea
              id="eval-persona"
              dir="auto"
              rows={2}
              maxLength={1000}
              value={draft.persona}
              placeholder={t("agents.evals.form.personaPlaceholder")}
              aria-invalid={!!errors.persona}
              onChange={(event) => update({ persona: event.target.value })}
            />
            {errors.persona && (
              <FieldError>{t("agents.evals.form.required")}</FieldError>
            )}
          </Field>

          <Field data-invalid={!!errors.goal}>
            <FieldLabel htmlFor="eval-goal">
              {t("agents.evals.form.goalLabel")}
            </FieldLabel>
            <Textarea
              id="eval-goal"
              dir="auto"
              rows={2}
              maxLength={500}
              value={draft.goal}
              placeholder={t("agents.evals.form.goalPlaceholder")}
              aria-invalid={!!errors.goal}
              onChange={(event) => update({ goal: event.target.value })}
            />
            {errors.goal && (
              <FieldError>{t("agents.evals.form.required")}</FieldError>
            )}
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="eval-dialect">
                {t("agents.evals.form.dialectLabel")}
              </FieldLabel>
              <Select
                items={dialectItems}
                value={draft.dialect}
                onValueChange={(next) => {
                  const dialect = EVAL_DIALECTS.find((item) => item === next);
                  if (dialect) update({ dialect });
                }}
              >
                <SelectTrigger id="eval-dialect" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="start">
                  {dialectItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="eval-outcome">
                {t("agents.evals.form.outcomeLabel")}
              </FieldLabel>
              <Select
                items={outcomeItems}
                value={draft.expectedOutcome}
                onValueChange={(next) => {
                  const outcome = EVAL_OUTCOMES.find((item) => item === next);
                  if (outcome) update({ expectedOutcome: outcome });
                }}
              >
                <SelectTrigger id="eval-outcome" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="start">
                  {outcomeItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>

          {draft.expectedOutcome === "answered" && (
            <Field>
              <FieldLabel htmlFor="eval-answer">
                {t("agents.evals.form.answerLabel")}
              </FieldLabel>
              <Input
                id="eval-answer"
                dir="auto"
                maxLength={300}
                value={draft.expectedAnswer}
                placeholder={t("agents.evals.form.answerPlaceholder")}
                onChange={(event) =>
                  update({ expectedAnswer: event.target.value })
                }
              />
              <FieldDescription>
                {t("agents.evals.form.answerHint")}
              </FieldDescription>
            </Field>
          )}

          <Field>
            <FieldLabel htmlFor="eval-opening">
              {t("agents.evals.form.openingLabel")}
            </FieldLabel>
            <Textarea
              id="eval-opening"
              disabled={draft.replayed}
              dir="auto"
              rows={2}
              maxLength={1000}
              value={draft.openingMessage}
              onChange={(event) =>
                update({ openingMessage: event.target.value })
              }
            />
            <FieldDescription>
              {draft.replayed
                ? t("agents.evals.form.replayedHint")
                : t("agents.evals.form.openingHint")}
            </FieldDescription>
          </Field>

          <Field className="sm:max-w-48">
            <FieldLabel htmlFor="eval-turns">
              {t("agents.evals.form.turnsLabel")}
            </FieldLabel>
            <Select
              items={turnItems}
              value={String(draft.maxTurns)}
              disabled={draft.replayed}
              onValueChange={(next) => {
                const turns = Number(next);
                if (Number.isInteger(turns) && turns >= 1) {
                  update({ maxTurns: turns });
                }
              }}
            >
              <SelectTrigger id="eval-turns" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {turnItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {save.isError && (
            <Alert variant="destructive">
              <Icons.TriangleAlert />
              <AlertDescription>{errorText(save.error)}</AlertDescription>
            </Alert>
          )}
        </form>
        <DialogFooter>
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>
            {t("agents.evals.form.cancel")}
          </Button>
          <Button
            type="submit"
            form="eval-scenario-form"
            disabled={save.isPending}
          >
            {save.isPending && <Spinner aria-hidden />}
            {t("agents.evals.form.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
