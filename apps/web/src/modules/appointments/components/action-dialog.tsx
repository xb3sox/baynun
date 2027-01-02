"use client";

import { Fragment, useEffect, useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DatePicker } from "@workspace/ui-web/date-range-picker";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import { Spinner } from "@workspace/ui-web/spinner";

import {
  formatDateTime,
  fromZonedInputValue,
  isolate,
  joinInputValue,
  splitInputValue,
  timeZoneCity,
  toZonedInputValue,
} from "~/modules/common/records/format";
import { DATE_FIELD } from "~/modules/contacts/components/contact-layout";

import { formatSlot } from "../lib/slot";
import {
  effectiveTime,
  isAiReadTime,
  isConfirmedAppointment,
  isPastAppointment,
} from "../lib/state";
import { useCustomerNotice } from "../lib/use-customer-notice";
import { findControl } from "../lib/use-kept-focus";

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
 * Where focus goes when the dialog closes: the control for this action if it
 * is still there (the primary button), else the "..." button (the menu item
 * that opened the dialog is gone with the menu), else the row itself. With its
 * sheet open, that is the sheet and not the row behind it. `true` keeps the
 * default when both are gone.
 */
export function dialogReturnFocus(
  appointmentId: string,
  action: DialogAction,
  root: ParentNode = document,
): HTMLElement | true {
  const row = Array.from(
    root.querySelectorAll<HTMLElement>("[data-appointment-id]"),
  ).findLast((element) => element.dataset.appointmentId === appointmentId);
  if (!row) return true;
  return (
    findControl(row, action) ??
    findControl(row, "overflow") ??
    row.querySelector("a") ??
    row
  );
}

/** Confirm needs a picker only when there is no time yet; the rest always do. */
export function needsTime(action: DialogAction): boolean {
  return action === "confirm" || action === "reschedule";
}

interface ActionDialogProps {
  organizationId: string;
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
}

/** Asks for the time, or for a yes, before the customer is told anything. */
export function ActionDialog({ target, ...props }: ActionDialogProps) {
  // The question on show stays while the window goes away.
  const [shown, setShown] = useState(target);
  if (target && target !== shown) setShown(target);
  const handleOpenChange = (open: boolean) => {
    if (!open && !props.pending) props.onClose();
  };
  const timeRef = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      open={target !== null}
      dialog={{ onOpenChange: handleOpenChange }}
      drawer={{ onOpenChange: handleOpenChange }}
    >
      {shown ? (
        <ModalContent
          initialFocus={needsTime(shown.action) ? timeRef : undefined}
          finalFocus={() =>
            dialogReturnFocus(shown.appointment.id, shown.action)
          }
        >
          <ActionForm
            key={`${shown.appointment.id}-${shown.action}`}
            {...props}
            target={shown}
            timeRef={timeRef}
          />
        </ModalContent>
      ) : null}
    </Modal>
  );
}

function ActionForm({
  organizationId,
  target,
  timeRef,
  pending,
  focusSignal,
  onSubmit,
  onClose,
}: ActionDialogProps & {
  target: DialogTarget;
  /** The date: where a time is asked for, it takes the focus. */
  timeRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { appointment, action } = target;
  const timeZone = appointment.timezone;
  const id = useId();
  const initial = effectiveTime(appointment);
  const [now] = useState(Date.now);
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
    if (focusSignal > 0 && withTime) timeRef.current?.focus();
  }, [focusSignal, withTime, timeRef]);

  // The picker still shows the time the API reported as taken: submitting
  // it is "confirm anyway", for exactly that instant.
  const overriding =
    !!target.conflictTime &&
    value === toZonedInputValue(target.conflictTime, timeZone);

  const isTimeChanged =
    initial !== null && value !== toZonedInputValue(initial, timeZone);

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
      initial && !isTimeChanged
        ? new Date(initial).toISOString()
        : fromZonedInputValue(value, timeZone);
    if (!iso) {
      setError(
        value
          ? t("appointments.timeInvalid", { zone: timeZone })
          : t("appointments.timeRequired"),
      );
      timeRef.current?.focus();
      return;
    }
    setError(null);
    onSubmit(target, iso);
  };

  // Another time than the one they have shows what it replaces.
  const note =
    initial && isTimeChanged
      ? t("appointments.dialog.current", {
          time: formatDateTime(initial, i18n.language, timeZone),
        })
      : isPastAppointment(appointment, now)
        ? t("appointments.timePassed")
        : isAiReadTime(appointment)
          ? t("appointments.timeKind.aiRead")
          : null;
  // Whose it is and what is lost: the window covers the row it came from.
  const facts = [
    appointment.contactName ?? t("contacts.guest"),
    initial ? formatSlot(initial, i18n.language, timeZone, now) : null,
    appointment.service,
  ].filter((fact) => fact !== null);

  const isEnd = action === "reject" || action === "cancel";
  const noticeKey = useCustomerNotice(organizationId, target);
  const notice = noticeKey ? (
    t(`appointments.${noticeKey}`)
  ) : (
    // One line, as the answer that takes its place; a box cannot stand in text.
    <span className="bg-foreground/8 inline-block h-3 w-48 animate-pulse rounded-full motion-reduce:animate-none">
      <span className="sr-only">{t("records.loading")}</span>
    </span>
  );
  const words = appointment.requestedTimeText;
  const shownError =
    error ?? (overriding ? t("appointments.dialog.timeTaken") : null);
  const describedBy = `${id}-zone ${id}-error`;

  return (
    <form noValidate onSubmit={submit} className="contents">
      <ModalHeader>
        <ModalTitle>{t(`appointments.dialog.${action}.${noun}`)}</ModalTitle>
        {isEnd ? (
          <p className="text-sm font-medium wrap-anywhere">
            {facts.map((fact, index) => (
              <Fragment key={index}>
                {index > 0 ? " · " : null}
                <bdi>{fact}</bdi>
              </Fragment>
            ))}
          </p>
        ) : null}
        {isEnd ? (
          <ModalDescription>
            {t(`appointments.dialog.${action}.description`)} {notice}
          </ModalDescription>
        ) : null}
      </ModalHeader>
      {withTime ? (
        <ModalBody className="flex flex-col gap-4 text-sm">
          {words ? (
            <p className="wrap-anywhere">
              {t("appointments.visitorWrote", { text: isolate(words) })}
            </p>
          ) : null}
          <div
            role="group"
            aria-labelledby={`${id}-label`}
            className="flex flex-col gap-2"
          >
            <Label id={`${id}-label`} htmlFor="appointment-date">
              {t("appointments.dialog.timeLabel")}
            </Label>
            <div className="flex gap-2">
              <DatePicker
                ref={timeRef}
                id="appointment-date"
                value={parts.date}
                onChange={(date) => change({ date })}
                locale={i18n.language}
                label={t("appointments.dialog.dateLabel")}
                placeholder={t("appointments.dialog.datePlaceholder")}
                aria-invalid={shownError ? true : undefined}
                aria-describedby={describedBy}
                className={cn(DATE_FIELD, "flex-1")}
              />
              <Input
                id="appointment-time"
                type="time"
                value={parts.time}
                aria-label={t("appointments.dialog.timeOnlyLabel")}
                aria-required
                aria-invalid={shownError ? true : undefined}
                aria-describedby={describedBy}
                onChange={(event) => change({ time: event.target.value })}
                className="w-36 shrink-0 md:w-32"
              />
            </div>
            <p id={`${id}-zone`} className="text-muted-foreground">
              {t("appointments.zone", {
                zone: timeZoneCity(timeZone, i18n.language),
              })}
            </p>
            <p
              id={`${id}-error`}
              role="alert"
              className="text-destructive empty:hidden"
            >
              {shownError}
            </p>
          </div>
          {note ? (
            <p
              className={
                isTimeChanged ? "text-muted-foreground" : "text-warning"
              }
            >
              {note}
            </p>
          ) : null}
          <ModalDescription className="max-md:text-start">
            {notice}
          </ModalDescription>
        </ModalBody>
      ) : null}
      <ModalFooter>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={onClose}
        >
          {isEnd ? t("appointments.keep") : t("records.cancel")}
        </Button>
        <Button
          type="submit"
          variant={isEnd ? "destructive" : "default"}
          disabled={pending}
          focusableWhenDisabled
        >
          {pending ? <Spinner aria-hidden /> : null}
          {overriding && needsTime(action)
            ? t(
                `appointments.dialog.anyway.${action === "confirm" ? "confirm" : "reschedule"}`,
              )
            : t(`appointments.actions.${action}`)}
        </Button>
      </ModalFooter>
    </form>
  );
}
