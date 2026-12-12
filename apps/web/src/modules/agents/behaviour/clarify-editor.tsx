"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Label } from "@workspace/ui-web/label";
import { Switch } from "@workspace/ui-web/switch";

import { BehaviourCard, BehaviourSaveRow } from "./behaviour-card";
import { useSaveBehaviour } from "./use-save-behaviour";

const ID = "behaviour-clarify";

/**
 * One short clarifying question for an unclear message, instead of a guess
 * or a refusal (issue #622). On by default.
 */
export function ClarifyEditor({
  orgId,
  agentId,
  saved,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  saved: boolean;
  canEdit: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const [enabled, setEnabled] = useState(saved);
  const mutation = useSaveBehaviour({
    orgId,
    agentId,
    savedTitle: t("agents.behaviour.clarify.saved"),
  });

  return (
    <BehaviourCard
      id={ID}
      title={t("agents.behaviour.clarify.title")}
      description={t("agents.behaviour.clarify.description")}
    >
      <form
        noValidate
        aria-labelledby={`${ID}-title`}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (mutation.isPending || enabled === saved) return;
          mutation.mutate({ clarifyingQuestions: enabled });
        }}
      >
        <fieldset
          disabled={!canEdit}
          className="flex items-center justify-between gap-3"
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${ID}-on`}>
              {t("agents.behaviour.clarify.enable")}
            </Label>
            <p id={`${ID}-on-hint`} className="text-muted-foreground text-xs">
              {t("agents.behaviour.clarify.enableHint")}
            </p>
          </div>
          <Switch
            id={`${ID}-on`}
            checked={enabled}
            disabled={!canEdit}
            aria-describedby={`${ID}-on-hint`}
            onCheckedChange={setEnabled}
          />
        </fieldset>
        <BehaviourSaveRow
          canEdit={canEdit}
          pending={mutation.isPending}
          error={mutation.error}
          saveLabel={t("agents.behaviour.clarify.save")}
        />
      </form>
    </BehaviourCard>
  );
}
