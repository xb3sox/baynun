"use client";

import { useTranslation } from "@workspace/i18n";
import { Input } from "@workspace/ui-web/input";
import { Textarea } from "@workspace/ui-web/textarea";

import { SetupField } from "./setup-field";

import type { StepProps } from "./step-props";

export function GoalStep({ setup, errorOf }: StepProps) {
  const { t } = useTranslation("dashboard");
  const { draft, change } = setup;
  return (
    <>
      <SetupField
        field="goal"
        label={t("missions.fields.goal")}
        hint={t("missions.fields.goalHint")}
        error={errorOf("goal")}
      >
        {(control) => (
          <Textarea
            {...control}
            dir="auto"
            maxLength={500}
            className="min-h-20 md:text-sm"
            placeholder={t("missions.fields.goalPlaceholder")}
            value={draft.goal}
            onChange={(event) => change({ goal: event.target.value }, "goal")}
          />
        )}
      </SetupField>
      <SetupField
        field="name"
        label={t("missions.fields.name")}
        hint={t("missions.fields.nameHint")}
        error={errorOf("name")}
      >
        {(control) => (
          <Input
            {...control}
            dir="auto"
            maxLength={120}
            value={draft.name}
            onChange={(event) => change({ name: event.target.value }, "name")}
          />
        )}
      </SetupField>
    </>
  );
}
