"use client";

import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DatePicker } from "@workspace/ui-web/date-range-picker";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";

import {
  formatDateTime,
  fromZonedInputValue,
  isolate,
  joinInputValue,
  splitInputValue,
  timeZoneLabel,
  toZonedInputValue,
} from "~/modules/common/records/format";

import { dialogNoticeKey } from "../lib/notice";
import {
  effectiveTime,
  isAiReadTime,
  isConfirmedAppointment,
} from "../lib/state";

import type { AppointmentSummary } from "../lib/types";

export type DialogAction = "confirm" | "reschedule" | "reject" | "cancel";

export interface DialogTarget {
  appointment: AppointmentSummary;
  action: DialogAction;
  /** Opened because the API said this request has no time yet. */
  timeRequired?: boolean;
  /** Opened because another appointment holds this time (ISO instant). */
  conflictTime?: string;
}

/**
 * Where focus goes when the dialog closes: the row's control for this action
 * if it is still there (the primary button), else the row's overflow menu
 * button (the menu item that opened the dialog is gone with the menu), else
 * the row itself. `true` keeps the default when the row is gone.
 */
export function dialogReturnFocus(
  appointmentId: string,
  action: DialogAction,
  root: ParentNode = document,
): HTMLElement | true {
  const row = Array.from(
    root.querySelectorAll<HTMLElement>("[data-appointment-id]"),
  ).find((element) => element.dataset.appointmentId === appointmentId);
  if (!row) return true;
  const byKey = (key: string) =>
    Array.from(row.querySelectorAll<HTMLElement>("[data-focus-key]")).find(
      (element) => element.dataset.focusKey === key,
    );
  return byKey(action) ?? byKey("overflow") ?? row;
}

/** Confirm needs a picker only when there is no time yet; the rest always do. */
export function needsTime(action: DialogAction): boolean {
  return action === "confirm" || action === "reschedule";
}

export function ActionDialog({
  target,
  pending,
  focusSignal,
  onSubmit,
  onClose,
}: {
  target: DialogTarget | null;
  pending: boolean;
  /** Bumped when the API said a time is missing: refocus the picker. */
  focusSignal: number;
  onSubmit: (
    target: DialogTarget,
    time: string | undefined,
    override?: boolean,
  ) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      {target ? (
        <ActionDialogBody
          key={`${target.appointment.id}-${target.action}`}
          target={target}
          pending={pending}
          focusSignal={focusSignal}
          onSubmit={onSubmit}
          onClose={onClose}
        />
      ) : null}
    </Dialog>
  );
}

function ActionDialogBody({
  target,
  pending,
  focusSignal,
  onSubmit,
  onClose,
}: {
  target: DialogTarget;
  pending: boolean;
  focusSignal: number;
  onSubmit: (
    target: DialogTarget,
    time: string | undefined,
    override?: boolean,
  ) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { appointment, action } = target;
  const timeZone = appointment.timezone;
  const inputRef = useRef<HTMLButtonElement>(null);
  const initial = effectiveTime(appointment);
  // A localized date picker plus a time field (#287): no native mm/dd/yyyy.
  const [parts, setParts] = useState(() => {
    const start = target.conflictTime ?? initial;
    return splitInputValue(start ? toZonedInputValue(start, timeZone) : "");
  });
  const value = joinInputValue(parts.date, parts.time);
  const change = (next: Partial<typeof parts>) => {
    setParts((current) => ({ ...current, ...next }));
    setError(null);
  };
  const [error, setError] = useState<string | null>(
    target.timeRequired ? t("appointments.timeRequired") : null,
  );
  const withTime = needsTime(action);
  const noun = isConfirmedAppointment(appointment.status)
    ? "appointment"
    : "request";

  // The API reported a missing time: show it and put the cursor in the picker.
  const [seenSignal, setSeenSignal] = useState(focusSignal);
  if (focusSignal !== seenSignal) {
    setSeenSignal(focusSignal);
    if (withTime) setError(t("appointments.timeRequired"));
  }
  useEffect(() => {
    if (focusSignal > 0 && withTime) inputRef.current?.focus();
  }, [focusSignal, withTime]);

  // The picker still shows the time the API reported as taken: submitting
  // it is "confirm anyway", for exactly that instant.
  const overriding =
    !!target.conflictTime &&
    value === toZonedInputValue(target.conflictTime, timeZone);

  const submit = (event: React.SyntheticEvent) => {
    event.preventDefault();
    if (!withTime) return onSubmit(target, undefined);
    if (overriding && target.conflictTime) {
      setError(null);
      return onSubmit(target, target.conflictTime, true);
    }
    // An untouched picker keeps the stored instant: a wall time that repeats
    // when clocks go back would otherwise resolve to the earlier hour.
    const iso =
      initial && value === toZonedInputValue(initial, timeZone)
        ? new Date(initial).toISOString()
        : fromZonedInputValue(value, timeZone);
    if (!iso) {
      setError(
        value
          ? t("appointments.timeInvalid", { zone: timeZone })
          : t("appointments.timeRequired"),
      );
      inputRef.current?.focus();
      return;
    }
    setError(null);
    onSubmit(target, iso);
  };

  const destructive = action === "reject" || action === "cancel";

  return (
    <DialogContent
      initialFocus={withTime ? inputRef : undefined}
      finalFocus={() => dialogReturnFocus(target.appointment.id, action)}
      className="sm:max-w-md"
    >
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle className="font-heading">
            {t(`appointments.dialog.${action}.${noun}`)}
          </DialogTitle>
          <DialogDescription>
            {t(`appointments.dialog.${action}.description`)}{" "}
            {t(`appointments.${dialogNoticeKey(appointment.channel)}`)}
          </DialogDescription>
        </DialogHeader>

        {withTime ? (
          <div
            role="group"
            aria-labelledby="appointment-time-label"
            className="flex flex-col gap-2"
          >
            <Label id="appointment-time-label" htmlFor="appointment-date">
              {t("appointments.dialog.timeLabel")}
            </Label>
            <div className="flex gap-2">
              <DatePicker
                ref={inputRef}
                id="appointment-date"
                value={parts.date}
                onChange={(date) => change({ date })}
                locale={i18n.language}
                label={t("appointments.dialog.dateLabel")}
                placeholder={t("appointments.dialog.datePlaceholder")}
                aria-invalid={error ? true : undefined}
                aria-describedby="appointment-time-zone appointment-time-error"
                className="min-w-0 flex-1"
              />
              <Input
                id="appointment-time"
                type="time"
                value={parts.time}
                aria-label={t("appointments.dialog.timeOnlyLabel")}
                aria-required
                aria-invalid={error ? true : undefined}
                aria-describedby="appointment-time-zone appointment-time-error"
                onChange={(e) => change({ time: e.target.value })}
                className="w-32 shrink-0"
              />
            </div>
            <p
              id="appointment-time-zone"
              className="text-muted-foreground text-xs"
            >
              {t("appointments.dialog.timeZone", {
                zone: timeZoneLabel(timeZone, i18n.language),
              })}
            </p>
            {appointment.requestedTimeText ? (
              <p className="text-muted-foreground text-xs">
                {t("appointments.visitorWrote", {
                  text: isolate(appointment.requestedTimeText),
                })}
              </p>
            ) : null}
            {initial && isAiReadTime(appointment) ? (
              <p className="text-muted-foreground text-xs">
                {t("appointments.dialog.aiRead", {
                  time: formatDateTime(initial, i18n.language, timeZone),
                })}
              </p>
            ) : initial ? (
              <p className="text-muted-foreground text-xs">
                {t("appointments.dialog.current", {
                  time: formatDateTime(initial, i18n.language, timeZone),
                })}
              </p>
            ) : null}
            <p
              id="appointment-time-error"
              role="alert"
              className="text-destructive text-sm"
            >
              {error ??
                (overriding ? t("appointments.dialog.timeTaken") : null)}
            </p>
          </div>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onClose}
          >
            {destructive ? t("appointments.keep") : t("records.cancel")}
          </Button>
          <Button
            type="submit"
            variant={destructive ? "destructive" : "default"}
            disabled={pending}
          >
            {overriding
              ? t(
                  `appointments.dialog.anyway.${action as "confirm" | "reschedule"}`,
                )
              : t(`appointments.actions.${action}`)}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
