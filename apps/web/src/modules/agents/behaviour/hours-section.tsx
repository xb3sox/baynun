"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";

import { toBusinessHoursPatch } from "./behaviour";
import { BehaviourSection, BehaviourSwitch } from "./behaviour-section";
import { HoursSheet } from "./hours-sheet";
import { HoursSummary } from "./hours-summary";
import { useSheet } from "./use-sheet";

import type { BusinessHoursDraft } from "./behaviour";

const ID = "behaviour-hours";

/** When the agent replies, and what customers get outside those hours. */
export function HoursSection({
  orgId,
  agentId,
  saved,
}: {
  orgId: string;
  agentId: string;
  saved: BusinessHoursDraft;
}) {
  const { t } = useTranslation("dashboard");
  const sheet = useSheet<BusinessHoursDraft>();

  return (
    <BehaviourSection
      id={ID}
      title={t("agents.behaviour.hours.title")}
      applies="saved"
      className="-mt-3"
    >
      <BehaviourSwitch
        id={`${ID}-enabled`}
        orgId={orgId}
        agentId={agentId}
        label={t("agents.behaviour.hours.enable")}
        hint={t("agents.behaviour.hours.enableHint")}
        saved={saved.enabled}
        toPatch={(enabled) => ({
          businessHours: { ...toBusinessHoursPatch(saved), enabled },
        })}
        // The hours are checked first: nothing is saved until Save.
        onTurnOn={() => sheet.show({ ...saved, enabled: true })}
      />
      {saved.enabled ? (
        <div className="pt-3 text-sm">
          <div className="flex items-center justify-between gap-3">
            <p className="font-medium">
              {t("agents.behaviour.hours.schedule")}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => sheet.show(saved)}
            >
              {t("agents.behaviour.hours.edit")}
            </Button>
          </div>
          <div className="text-muted-foreground">
            <HoursSummary hours={saved} />
          </div>
        </div>
      ) : null}
      {sheet.value ? (
        <HoursSheet
          key={sheet.key}
          open={sheet.isOpen}
          onClose={sheet.hide}
          orgId={orgId}
          agentId={agentId}
          saved={saved}
          initial={sheet.value}
        />
      ) : null}
    </BehaviourSection>
  );
}
