"use client";

import { useId, useMemo, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Input } from "@workspace/ui-web/input";
import { OptionRows } from "@workspace/ui-web/option-rows";

import {
  timeZoneCity,
  timeZoneIds,
  timeZoneLabel,
} from "~/modules/common/records/format";

import { MISSION_APPROVALS } from "../../lib/missions";
import { formatHour, HOURS } from "../../lib/quiet-hours";
import { approvalHint } from "./approval-hint";
import { fieldId, SetupError, SetupField, SetupSelect } from "./setup-field";

import type { MissionDraft } from "../../lib/missions";
import type { StepProps } from "./step-props";

export function FollowUpsStep(props: StepProps) {
  const { t } = useTranslation("dashboard");
  const { setup } = props;
  const { draft, change } = setup;
  const approvalLabel = useId();
  return (
    <>
      <p className="text-muted-foreground text-sm text-pretty">
        {t("missions.rules")}
      </p>
      <div className="grid gap-5 sm:grid-cols-2">
        <NumberField {...props} field="maxAttempts" min={1} max={10} />
        <NumberField {...props} field="followUpAfterHours" min={1} max={720} />
      </div>
      <div className="flex flex-col gap-2">
        <p id={approvalLabel} className="text-sm font-medium">
          {t("missions.fields.approval")}
        </p>
        <OptionRows
          labelledBy={approvalLabel}
          value={draft.approval}
          onChange={(approval) => change({ approval })}
          options={MISSION_APPROVALS.map((approval) => ({
            value: approval,
            label: t(`missions.approval.${approval}`),
            description: t(approvalHint(approval, draft.channel)),
          }))}
        />
      </div>
      <QuietHours {...props} />
    </>
  );
}

function NumberField({
  field,
  min,
  max,
  setup,
  errorOf,
}: StepProps & {
  field: "maxAttempts" | "followUpAfterHours";
  min: number;
  max: number;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <SetupField
      field={field}
      label={t(`missions.fields.${field}`)}
      hint={t(`missions.fields.${field}Hint`)}
      error={errorOf(field)}
    >
      {(control) => (
        <Input
          {...control}
          type="number"
          inputMode="numeric"
          dir="ltr"
          min={min}
          max={max}
          step={1}
          // No arrows: they push the number away from the edge.
          className="[appearance:textfield] rtl:text-right [&::-webkit-inner-spin-button]:appearance-none"
          value={setup.draft[field]}
          onChange={(event) =>
            setup.change({ [field]: event.target.value }, field)
          }
        />
      )}
    </SetupField>
  );
}

/** One sentence that is right for most; the hours open only to change them. */
function QuietHours({ setup, errorOf }: StepProps) {
  const { t, i18n } = useTranslation("dashboard");
  const { draft, change } = setup;
  const [isOpen, setIsOpen] = useState(false);
  const hoursId = useId();
  const error = errorOf("quietHours");
  const zoneError = errorOf("timezone");
  const isShown = isOpen || Boolean(error ?? zoneError);

  return (
    <div
      role="group"
      aria-labelledby={`${hoursId}-label`}
      className="flex flex-col gap-2"
    >
      <p id={`${hoursId}-label`} className="text-sm font-medium">
        {t("missions.fields.quietHours")}
      </p>
      <div className="flex items-start justify-between gap-3 text-sm">
        <p className="text-muted-foreground">
          <QuietLine draft={draft} />
        </p>
        {isShown ? null : (
          <Button
            type="button"
            variant="link"
            aria-label={`${t("missions.steps.change")}: ${t("missions.fields.quietHours")}`}
            aria-expanded={false}
            className="-my-1 h-auto min-h-7 shrink-0 px-0 max-md:-my-3 max-md:min-h-11"
            onClick={() => {
              setIsOpen(true);
              // The button is gone: go to what it opened.
              requestAnimationFrame(() =>
                document.getElementById(fieldId("quietStart"))?.focus(),
              );
            }}
          >
            {t("missions.steps.change")}
          </Button>
        )}
      </div>
      {isShown ? (
        <div className="flex flex-col gap-5 pt-1">
          <div className="grid grid-cols-2 gap-3 sm:gap-5">
            {(["quietStart", "quietEnd"] as const).map((field) => (
              <SetupSelect
                key={field}
                field={field}
                label={t(`missions.fields.${field}`)}
                items={HOURS.map((hour) => ({
                  value: String(hour),
                  label: formatHour(hour, i18n.language),
                }))}
                value={draft[field]}
                onChange={(value) => change({ [field]: value }, "quietHours")}
              />
            ))}
          </div>
          <p className="text-muted-foreground -mt-3 text-[0.8125rem]">
            {t("missions.fields.quietHoursHint")}
          </p>
          {error ? <SetupError>{error}</SetupError> : null}
          <TimeZoneField draft={draft} change={change} error={zoneError} />
        </div>
      ) : null}
    </div>
  );
}

function TimeZoneField({
  draft,
  change,
  error,
}: Pick<StepProps["setup"], "draft" | "change"> & {
  error: string | undefined;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const zones = useMemo(
    () =>
      timeZoneIds(draft.timezone).map((zone) => ({
        value: zone,
        label: timeZoneLabel(zone, i18n.language),
      })),
    [draft.timezone, i18n.language],
  );
  return (
    <SetupSelect
      field="timezone"
      label={t("missions.fields.timezone")}
      items={zones}
      value={draft.timezone}
      onChange={(timezone) => change({ timezone }, "timezone")}
      error={error}
    />
  );
}

export function QuietLine({
  draft,
}: {
  draft: Pick<MissionDraft, "quietStart" | "quietEnd" | "timezone">;
}) {
  const { t, i18n } = useTranslation("dashboard");
  if (draft.quietStart === draft.quietEnd) {
    return t("missions.steps.noQuietLine");
  }
  return t("missions.steps.quietLine", {
    start: formatHour(Number(draft.quietStart), i18n.language),
    end: formatHour(Number(draft.quietEnd), i18n.language),
    zone: timeZoneCity(draft.timezone, i18n.language),
  });
}
