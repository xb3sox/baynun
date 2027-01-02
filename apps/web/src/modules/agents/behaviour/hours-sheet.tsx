"use client";

import { useMemo, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { ComboboxSelect } from "@workspace/ui-web/combobox";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { Textarea } from "@workspace/ui-web/textarea";

import { timeZoneIds, timeZoneLabel } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";

import {
  buildBusinessHoursPatch,
  copyDayToOpenDays,
  DEFAULT_SLOT,
  EXTRA_SLOT,
  OFFLINE_REPLY_MAX_LENGTH,
  SLOTS_PER_DAY_MAX,
  WEEK_DAYS,
  weekdayName,
} from "./behaviour";
import { EditSheet } from "./edit-sheet";
import { useBehaviourErrorText } from "./use-behaviour-error-text";
import { useSaveBehaviour } from "./use-save-behaviour";

import type { BusinessHoursDraft, HoursSlot } from "./behaviour";

const ID = "behaviour-hours";

interface HoursError {
  error: "noHours" | "range";
  invalidSlots: number[];
}

/** Opening hours per day and the reply sent outside them. */
export function HoursSheet({
  open,
  onClose,
  orgId,
  agentId,
  saved,
  initial,
}: {
  open: boolean;
  onClose: () => void;
  orgId: string;
  agentId: string;
  saved: BusinessHoursDraft;
  initial: BusinessHoursDraft;
}) {
  const { t, i18n } = useTranslation(["dashboard", "common"]);
  const errorText = useBehaviourErrorText();
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<HoursError | null>(null);
  const mutation = useSaveBehaviour({ orgId, agentId });

  const zones = useMemo(
    () =>
      timeZoneIds(initial.timezone).map((zone) => ({
        value: zone,
        label: timeZoneLabel(zone, i18n.language),
        keywords: zone,
      })),
    [initial.timezone, i18n.language],
  );

  const update = (patch: Partial<BusinessHoursDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };

  return (
    <EditSheet
      open={open}
      onClose={onClose}
      title={t("agents.behaviour.hours.title")}
      isDirty={JSON.stringify(draft) !== JSON.stringify(initial)}
      isPending={mutation.isPending}
      error={mutation.error ? errorText(mutation.error) : null}
      onSubmit={() => {
        const result = buildBusinessHoursPatch(saved, draft);
        if (!result.ok) {
          setError(result);
          const [first] = result.invalidSlots;
          document
            .getElementById(
              first === undefined ? `${ID}-day-0` : `${ID}-slot-${first}`,
            )
            ?.focus();
        } else if (result.patch) {
          mutation.mutate(
            { businessHours: result.patch },
            { onSuccess: onClose },
          );
        } else onClose();
      }}
    >
      <Field>
        <FieldLabel htmlFor={`${ID}-timezone`}>
          {t("agents.behaviour.hours.timezone")}
        </FieldLabel>
        <ComboboxSelect
          id={`${ID}-timezone`}
          label={t("agents.behaviour.hours.timezone")}
          options={zones}
          value={draft.timezone}
          onChange={(timezone) => {
            if (timezone) update({ timezone });
          }}
          placeholder={t("agents.behaviour.hours.timezone")}
          searchLabel={t("agents.behaviour.hours.searchZone")}
          emptyText={t("common:ui.noMatches")}
        />
      </Field>

      <fieldset
        className="min-w-0"
        aria-describedby={error ? `${ID}-error` : undefined}
      >
        <legend className="mb-1 text-sm font-medium">
          {t("agents.behaviour.hours.daysLegend")}
        </legend>
        <ul className="divide-y">
          {WEEK_DAYS.map((day) => (
            <DayRow
              key={day}
              day={day}
              schedule={draft.schedule}
              invalidSlots={error?.invalidSlots ?? []}
              onChange={(schedule) => update({ schedule })}
            />
          ))}
        </ul>
        {error ? (
          <FieldError id={`${ID}-error`} className="mt-2">
            {t(`agents.behaviour.hours.errors.${error.error}`)}
          </FieldError>
        ) : null}
      </fieldset>

      <Field>
        <FieldLabel htmlFor={`${ID}-offline`}>
          {t("agents.behaviour.hours.offlineLabel")}
        </FieldLabel>
        <Textarea
          id={`${ID}-offline`}
          dir="auto"
          maxLength={OFFLINE_REPLY_MAX_LENGTH}
          value={draft.offlineReply}
          aria-describedby={`${ID}-offline-hint`}
          onChange={(event) => update({ offlineReply: event.target.value })}
          className="min-h-20 md:text-sm"
        />
        <FieldDescription id={`${ID}-offline-hint`}>
          {t("agents.behaviour.hours.offlineHint")}
        </FieldDescription>
      </Field>
    </EditSheet>
  );
}

/** One day: open or not, its hours, and a menu for the rest. */
function DayRow({
  day,
  schedule,
  invalidSlots,
  onChange,
}: {
  day: number;
  schedule: HoursSlot[];
  invalidSlots: number[];
  onChange: (schedule: HoursSlot[]) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const name = weekdayName(day, i18n.language);
  const slots = schedule.flatMap((slot, index) =>
    slot.dayOfWeek === day ? [{ slot, index }] : [],
  );
  const setSlot = (index: number, patch: Partial<HoursSlot>) =>
    onChange(
      schedule.map((slot, i) => (i === index ? { ...slot, ...patch } : slot)),
    );

  return (
    <li className="grid min-h-13 grid-cols-[1fr_auto] items-start gap-x-3 gap-y-1 py-2 sm:grid-cols-[8.5rem_1fr_auto]">
      <Label
        htmlFor={`${ID}-day-${day}`}
        className="flex min-h-9 items-center gap-2.5 font-normal max-sm:min-h-11"
      >
        <Checkbox
          id={`${ID}-day-${day}`}
          checked={slots.length > 0}
          onCheckedChange={(isOpen) =>
            onChange(
              isOpen
                ? [...schedule, { dayOfWeek: day, ...DEFAULT_SLOT }]
                : schedule.filter((slot) => slot.dayOfWeek !== day),
            )
          }
        />
        {name}
      </Label>
      {slots.length > 0 ? (
        <>
          <div className="flex flex-col gap-2 max-sm:col-span-2 max-sm:row-start-2">
            {slots.map(({ slot, index }) => {
              const isInvalid = invalidSlots.includes(index) || undefined;
              return (
                <div key={index} className="flex items-center gap-2">
                  <Input
                    id={`${ID}-slot-${index}`}
                    type="time"
                    dir="ltr"
                    className="min-w-0 flex-1"
                    value={slot.startTime}
                    aria-label={t("agents.behaviour.hours.opensAt", {
                      day: name,
                    })}
                    aria-invalid={isInvalid}
                    onChange={(event) =>
                      setSlot(index, { startTime: event.target.value })
                    }
                  />
                  <span aria-hidden className="text-muted-foreground">
                    –
                  </span>
                  <Input
                    type="time"
                    dir="ltr"
                    className="min-w-0 flex-1"
                    value={slot.endTime}
                    aria-label={t("agents.behaviour.hours.closesAt", {
                      day: name,
                    })}
                    aria-invalid={isInvalid}
                    onChange={(event) =>
                      setSlot(index, { endTime: event.target.value })
                    }
                  />
                  {slots.length > 1 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="text-muted-foreground max-md:size-11"
                      aria-label={t("agents.behaviour.hours.removeSlot", {
                        day: name,
                        start: slot.startTime,
                        end: slot.endTime,
                      })}
                      onClick={() =>
                        onChange(schedule.filter((_, i) => i !== index))
                      }
                    >
                      <Icons.X aria-hidden />
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
          <div className="flex min-h-9 items-center">
            <RowMenu name={name}>
              {slots.length < SLOTS_PER_DAY_MAX ? (
                <DropdownMenuItem
                  onClick={() =>
                    onChange([...schedule, { dayOfWeek: day, ...EXTRA_SLOT }])
                  }
                >
                  <Icons.Plus aria-hidden />
                  {t("agents.behaviour.hours.addSlot")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                onClick={() => onChange(copyDayToOpenDays(schedule, day))}
              >
                <Icons.Copy aria-hidden />
                {t("agents.behaviour.hours.copyDay", { day: name })}
              </DropdownMenuItem>
            </RowMenu>
          </div>
        </>
      ) : (
        <p className="text-muted-foreground flex min-h-9 items-center text-sm max-sm:min-h-11 sm:col-span-2">
          {t("agents.behaviour.hours.closed")}
        </p>
      )}
    </li>
  );
}
