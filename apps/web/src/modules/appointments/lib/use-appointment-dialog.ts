"use client";

import { useState } from "react";

import { errorKeyOf } from "~/modules/common/records/errors";

import { canConfirmDirectly, effectiveTime } from "./state";
import { useAppointmentAction } from "./use-appointment-action";

import type { DialogTarget } from "../components/action-dialog";
import type { AppointmentAction } from "./state";
import type { AppointmentSummary } from "./types";

/**
 * Staff actions on the page: which run at once, which ask first, and what the
 * dialog says when the API wants a time or finds the time taken. `find` knows
 * the rows of the list and the appointment in the sheet.
 */
export function useAppointmentDialog(
  organizationId: string,
  find: (appointmentId: string) => AppointmentSummary | undefined,
) {
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);

  const action = useAppointmentAction(
    organizationId,
    (appointmentId) => {
      // The API wanted a time: open the picker, or point at it if already open.
      if (dialog && dialog.appointment.id !== appointmentId) return;
      const appointment = find(appointmentId);
      setDialog(
        (current) =>
          current ??
          (appointment
            ? { appointment, action: "confirm" as const, timeRequired: true }
            : null),
      );
      setFocusSignal((n) => n + 1);
    },
    (appointmentId, name, time) => {
      // Another appointment holds this time: show it, offer "confirm anyway".
      if (dialog && dialog.appointment.id !== appointmentId) return;
      const appointment = find(appointmentId);
      const taken = time ?? (appointment ? effectiveTime(appointment) : null);
      if (!appointment || !taken) return;
      if (name !== "confirm" && name !== "reschedule") return;
      setDialog({
        appointment,
        action: name,
        conflictTime: new Date(taken).toISOString(),
      });
    },
  );

  // Only close the dialog that belongs to the finished request.
  const closeDialogFor = (appointmentId: string) =>
    setDialog((current) =>
      current?.appointment.id === appointmentId ? null : current,
    );

  const run = (
    appointmentId: string,
    name: AppointmentAction,
    time?: string,
    override?: boolean,
  ) =>
    action.mutate(
      { organizationId, appointmentId, action: name, time, override },
      {
        onSuccess: () => closeDialogFor(appointmentId),
        // A missing or taken time keeps the dialog open; anything else (a
        // stale screen, no permission) has already been explained and
        // refreshed.
        onError: (error) => {
          const key = errorKeyOf(error);
          if (key !== "errorTimeRequired" && key !== "errorTimeTaken") {
            closeDialogFor(appointmentId);
          }
        },
      },
    );

  return {
    pendingId: action.isPending ? action.variables.appointmentId : undefined,
    start: (appointment: AppointmentSummary, name: AppointmentAction) => {
      if (name === "complete") return run(appointment.id, name);
      // An AI-read time and one that is gone always go through the picker.
      // Otherwise confirm the time staff see: the double-confirm check and
      // any "confirm anyway" then refer to exactly this instant.
      const shown = effectiveTime(appointment);
      if (
        name === "confirm" &&
        shown &&
        canConfirmDirectly(appointment, Date.now())
      ) {
        return run(appointment.id, name, new Date(shown).toISOString());
      }
      setDialog({ appointment, action: name });
    },
    dialogProps: {
      target: dialog,
      pending: action.isPending,
      focusSignal,
      onSubmit: (target: DialogTarget, time?: string, override?: boolean) =>
        run(target.appointment.id, target.action, time, override),
      onClose: () => setDialog(null),
    },
  };
}
