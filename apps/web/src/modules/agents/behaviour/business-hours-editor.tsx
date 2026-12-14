"use client";

import { useMemo, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Switch } from "@workspace/ui-web/switch";
import { Textarea } from "@workspace/ui-web/textarea";

import { timeZoneIds, timeZoneLabel } from "~/modules/common/records/format";

import {
  buildBusinessHoursPatch,
  DEFAULT_SLOT,
  EXTRA_SLOT,
  OFFLINE_REPLY_MAX_LENGTH,
  SLOTS_PER_DAY_MAX,
  WEEK_DAYS,
  weekdayName,
} from "./behaviour";
import { BehaviourCard, BehaviourSaveRow } from "./behaviour-card";
import { useSaveBehaviour } from "./use-save-behaviour";

import type { BusinessHoursDraft, HoursSlot } from "./behaviour";

const ID = "behaviour-hours";

interface HoursError {
  error: "noHours" | "range";
  invalidSlots: number[];
}

/** Opening hours per day and the reply sent outside them. */
export function BusinessHoursEditor({
  orgId,
  agentId,
  saved,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  saved: BusinessHoursDraft;
  canEdit: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<HoursError | null>(null);
  const mutation = useSaveBehaviour({
    orgId,
    agentId,
    savedTitle: t("agents.behaviour.hours.saved"),
  });

  const zones = useMemo(
    () =>
      timeZoneIds(draft.timezone).map((zone) => ({
        value: zone,
        label: timeZoneLabel(zone, i18n.language),
      })),
    [draft.timezone, i18n.language],
  );

  const update = (patch: Partial<BusinessHoursDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setError(null);
  };
  const setSchedule = (schedule: HoursSlot[]) => update({ schedule });
  const setSlot = (index: number, patch: Partial<HoursSlot>) =>
    setSchedule(
      draft.schedule.map((slot, i) =>
        i === index ? { ...slot, ...patch } : slot,
      ),
    );

  return (
    <BehaviourCard
      id={ID}
      title={t("agents.behaviour.hours.title")}
      description={t("agents.behaviour.hours.description")}
    >
      <form
        noValidate
        aria-labelledby={`${ID}-title`}
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (mutation.isPending) return;
          const result = buildBusinessHoursPatch(saved, draft);
          if (!result.ok) {
            setError(result);
            return;
          }
          if (result.patch) mutation.mutate({ businessHours: result.patch });
        }}
      >
        <fieldset disabled={!canEdit} className="flex min-w-0 flex-col gap-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${ID}-enabled`}>
                {t("agents.behaviour.hours.enable")}
              </Label>
              <p
                id={`${ID}-enabled-hint`}
                className="text-muted-foreground text-xs"
              >
                {t("agents.behaviour.hours.enableHint")}
              </p>
            </div>
            <Switch
              id={`${ID}-enabled`}
              checked={draft.enabled}
              disabled={!canEdit}
              aria-describedby={`${ID}-enabled-hint`}
              onCheckedChange={(enabled) => update({ enabled })}
            />
          </div>

          <Field>
            <FieldLabel htmlFor={`${ID}-timezone`}>
              {t("agents.behaviour.hours.timezone")}
            </FieldLabel>
            <Select
              items={zones}
              value={draft.timezone}
              disabled={!canEdit}
              onValueChange={(next) => {
                if (next) update({ timezone: next });
              }}
            >
              <SelectTrigger id={`${ID}-timezone`} className="w-full max-w-md">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {zones.map((zone) => (
                  <SelectItem key={zone.value} value={zone.value}>
                    <bdi>{zone.label}</bdi>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <fieldset
            className="flex min-w-0 flex-col gap-2"
            aria-describedby={error ? `${ID}-error` : undefined}
          >
            <legend className="mb-2 text-sm font-medium">
              {t("agents.behaviour.hours.daysLegend")}
            </legend>
            {WEEK_DAYS.map((day) => {
              const dayName = weekdayName(day, i18n.language);
              const slots = draft.schedule.flatMap((slot, index) =>
                slot.dayOfWeek === day ? [{ slot, index }] : [],
              );
              const isOpen = slots.length > 0;
              return (
                <div
                  key={day}
                  className="bg-muted/60 flex flex-col gap-2 rounded-lg p-3 sm:flex-row sm:items-start"
                >
                  <div className="flex min-h-9 items-center gap-2 sm:w-36 sm:shrink-0">
                    <Checkbox
                      id={`${ID}-day-${day}`}
                      checked={isOpen}
                      onCheckedChange={(checked) =>
                        setSchedule(
                          checked
                            ? [
                                ...draft.schedule,
                                { dayOfWeek: day, ...DEFAULT_SLOT },
                              ]
                            : draft.schedule.filter(
                                (slot) => slot.dayOfWeek !== day,
                              ),
                        )
                      }
                    />
                    <Label htmlFor={`${ID}-day-${day}`}>{dayName}</Label>
                  </div>
                  {isOpen ? (
                    <div className="flex flex-1 flex-wrap items-center gap-x-4 gap-y-2">
                      {slots.map(({ slot, index }) => {
                        const isInvalid =
                          error?.invalidSlots.includes(index) ?? false;
                        return (
                          <div
                            key={index}
                            className="flex max-w-full min-w-0 items-center gap-2"
                          >
                            <Input
                              type="time"
                              dir="ltr"
                              className="w-32 min-w-0"
                              value={slot.startTime}
                              aria-label={t("agents.behaviour.hours.opensAt", {
                                day: dayName,
                              })}
                              aria-invalid={isInvalid || undefined}
                              onChange={(event) =>
                                setSlot(index, {
                                  startTime: event.target.value,
                                })
                              }
                            />
                            <span aria-hidden="true">–</span>
                            <Input
                              type="time"
                              dir="ltr"
                              className="w-32 min-w-0"
                              value={slot.endTime}
                              aria-label={t("agents.behaviour.hours.closesAt", {
                                day: dayName,
                              })}
                              aria-invalid={isInvalid || undefined}
                              onChange={(event) =>
                                setSlot(index, { endTime: event.target.value })
                              }
                            />
                            {slots.length > 1 && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t(
                                  "agents.behaviour.hours.removeSlot",
                                  {
                                    day: dayName,
                                    start: slot.startTime,
                                    end: slot.endTime,
                                  },
                                )}
                                onClick={() =>
                                  setSchedule(
                                    draft.schedule.filter(
                                      (_, i) => i !== index,
                                    ),
                                  )
                                }
                              >
                                <Icons.X aria-hidden />
                              </Button>
                            )}
                          </div>
                        );
                      })}
                      {slots.length < SLOTS_PER_DAY_MAX && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="w-fit"
                          aria-label={t("agents.behaviour.hours.addSlotFor", {
                            day: dayName,
                          })}
                          onClick={() =>
                            setSchedule([
                              ...draft.schedule,
                              { dayOfWeek: day, ...EXTRA_SLOT },
                            ])
                          }
                        >
                          <Icons.Plus aria-hidden />
                          {t("agents.behaviour.hours.addSlot")}
                        </Button>
                      )}
                    </div>
                  ) : (
                    <p className="text-muted-foreground flex min-h-9 items-center text-sm">
                      {t("agents.behaviour.hours.closed")}
                    </p>
                  )}
                </div>
              );
            })}
          </fieldset>
          {error && (
            <FieldError id={`${ID}-error`}>
              {t(`agents.behaviour.hours.errors.${error.error}`)}
            </FieldError>
          )}

          <Field>
            <FieldLabel htmlFor={`${ID}-offline`}>
              {t("agents.behaviour.hours.offlineLabel")}
            </FieldLabel>
            <Textarea
              id={`${ID}-offline`}
              dir="auto"
              rows={3}
              maxLength={OFFLINE_REPLY_MAX_LENGTH}
              value={draft.offlineReply}
              aria-describedby={`${ID}-offline-hint`}
              onChange={(event) => update({ offlineReply: event.target.value })}
            />
            <FieldDescription id={`${ID}-offline-hint`}>
              {t("agents.behaviour.hours.offlineHint")}
            </FieldDescription>
          </Field>
        </fieldset>
        <BehaviourSaveRow
          canEdit={canEdit}
          pending={mutation.isPending}
          error={mutation.error}
          saveLabel={t("agents.behaviour.hours.save")}
        />
      </form>
    </BehaviourCard>
  );
}
