"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Label } from "@workspace/ui-web/label";
import { Switch } from "@workspace/ui-web/switch";

import { FOLLOW_UPS_MAX } from "../lib/hosted-chat";
import { BehaviourCard, BehaviourSaveRow } from "./behaviour-card";
import { useSaveBehaviour } from "./use-save-behaviour";

const ID = "behaviour-follow-ups";

/**
 * Up to 3 suggested follow-up replies after each AI answer, in the widget
 * and the hosted chat (issue #101).
 */
export function FollowUpsEditor({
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
    savedTitle: t("agents.behaviour.followUps.saved"),
  });

  return (
    <BehaviourCard
      id={ID}
      title={t("agents.behaviour.followUps.title")}
      description={t("agents.behaviour.followUps.description", {
        max: FOLLOW_UPS_MAX,
      })}
    >
      <form
        noValidate
        aria-labelledby={`${ID}-title`}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (mutation.isPending || enabled === saved) return;
          mutation.mutate({ followUpSuggestions: enabled });
        }}
      >
        <fieldset
          disabled={!canEdit}
          className="flex items-center justify-between gap-3"
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${ID}-on`}>
              {t("agents.behaviour.followUps.enable")}
            </Label>
            <p id={`${ID}-on-hint`} className="text-muted-foreground text-xs">
              {t("agents.behaviour.followUps.enableHint")}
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
          saveLabel={t("agents.behaviour.followUps.save")}
        />
      </form>
    </BehaviourCard>
  );
}
