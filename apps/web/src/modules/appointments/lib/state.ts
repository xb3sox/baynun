import {
  APPOINTMENT_STATUSES,
  APPOINTMENT_TRANSITIONS,
} from "@workspace/shared/constants";

import type { AppointmentDetail, AppointmentSummary } from "./types";
import type {
  AppointmentAction,
  AppointmentStatus,
} from "@workspace/shared/constants";
import type { StatusTone } from "~/modules/common/records/status-badge";

export { APPOINTMENT_STATUSES };
export type { AppointmentAction, AppointmentStatus };

/** Amber waits for staff, green is agreed, grey is over. */
const STATUS_TONE = {
  requested: "warning",
  confirmed: "success",
  rescheduled: "warning",
  rejected: "neutral",
  cancelled: "neutral",
  completed: "neutral",
} satisfies Record<AppointmentStatus, StatusTone>;

export function appointmentStatusTone(status: AppointmentStatus): StatusTone {
  return STATUS_TONE[status];
}

/** The order of a menu: the good end first, the two that close it last. */
export const APPOINTMENT_ACTIONS = [
  "confirm",
  "complete",
  "reschedule",
  "reject",
  "cancel",
] as const satisfies readonly AppointmentAction[];

/** Which staff actions the API allows from this status (the API still decides). */
export function allowedActions(
  status: AppointmentStatus,
): Record<AppointmentAction, boolean> {
  const result = {} as Record<AppointmentAction, boolean>;
  for (const action of APPOINTMENT_ACTIONS) {
    result[action] = (
      APPOINTMENT_TRANSITIONS[action].from as readonly AppointmentStatus[]
    ).includes(status);
  }
  return result;
}

/**
 * Until staff confirm, it is only a request. "Rescheduled" also stays a
 * request: nobody has told the customer yet.
 */
export function isConfirmedAppointment(status: AppointmentStatus): boolean {
  return status === "confirmed" || status === "completed";
}

/** Waits for staff, whatever its time: a new request, or a moved one. */
function isToConfirm(status: AppointmentStatus): boolean {
  return status === "requested" || status === "rescheduled";
}

/** One appointment loaded by itself, in the shape a row of the list has. */
export function summaryOf({
  contact,
  conversation,
  ...appointment
}: AppointmentDetail): AppointmentSummary {
  return {
    ...appointment,
    channel: conversation.channel,
    contactName: contact?.name ?? null,
  };
}

interface Timed {
  status: AppointmentStatus;
  requestedAt: string | null;
  /** "ai": the requested time is the AI's reading of the customer's words. */
  requestedAtSource?: "ai" | null;
  confirmedAt: string | null;
  createdAt: string;
}

/** Matches the API: the confirmed time, else the requested one. */
export function effectiveTime(appointment: Timed): string | null {
  return appointment.confirmedAt ?? appointment.requestedAt;
}

/**
 * The time shown is the AI's unverified reading of the customer's message,
 * not an agreed time: label it so, and make staff check it before confirming.
 */
export function isAiReadTime(appointment: Timed): boolean {
  return (
    appointment.confirmedAt === null &&
    appointment.requestedAt !== null &&
    appointment.requestedAtSource === "ai"
  );
}

/** Staff still have to hold the time ahead against the customer's own words. */
export function isTimeUnchecked(appointment: Timed, now: number): boolean {
  return (
    isToConfirm(appointment.status) &&
    isAiReadTime(appointment) &&
    !isPastAppointment(appointment, now)
  );
}

/**
 * Confirm is one click only for a time staff already set (a reschedule) that
 * is still ahead. Otherwise staff confirm or adjust the time in the picker; the API never
 * confirms the AI-read time implicitly.
 */
export function canConfirmDirectly(appointment: Timed, now: number): boolean {
  return (
    appointment.confirmedAt !== null && !isPastAppointment(appointment, now)
  );
}

const ts = (value: string) => new Date(value).getTime();

/** Its time is gone. One without a time never is. */
export function isPastAppointment(appointment: Timed, now: number): boolean {
  const time = effectiveTime(appointment);
  return time !== null && ts(time) < now;
}

/**
 * The one button on a row: confirm a request, or complete a confirmed
 * appointment once its time is gone. Everything else is in the "..." menu.
 */
export function primaryAction(
  appointment: Timed,
  now: number,
): AppointmentAction | undefined {
  const { status } = appointment;
  if (isToConfirm(status)) return "confirm";
  return status === "confirmed" && isPastAppointment(appointment, now)
    ? "complete"
    : undefined;
}

/**
 * It waits for staff, and there is no time ahead to agree to: the button asks
 * for one, instead of confirming what is missing or gone.
 */
export function needsNewTime(appointment: Timed, now: number): boolean {
  return (
    isToConfirm(appointment.status) &&
    (effectiveTime(appointment) === null || isPastAppointment(appointment, now))
  );
}

/** The words on that button. */
export function primaryLabelKey(
  appointment: Timed,
  action: AppointmentAction,
  now: number,
) {
  return action === "confirm" && needsNewTime(appointment, now)
    ? ("appointments.setTime" as const)
    : (`appointments.actions.${action}` as const);
}

/** The allowed staff actions that are not the row's button, in menu order. */
export function overflowActions(
  appointment: Timed,
  now: number,
): AppointmentAction[] {
  const allowed = allowedActions(appointment.status);
  const primary = primaryAction(appointment, now);
  return APPOINTMENT_ACTIONS.filter(
    (action) => allowed[action] && action !== primary,
  );
}

export type AppointmentGroupId = "toConfirm" | "upcoming" | "past" | "closed";

export interface AppointmentGroup<T> {
  id: AppointmentGroupId;
  items: T[];
}

function groupOf(appointment: Timed, now: number): AppointmentGroupId {
  if (isToConfirm(appointment.status)) return "toConfirm";
  if (appointment.status !== "confirmed") return "closed";
  return isPastAppointment(appointment, now) ? "past" : "upcoming";
}

/** Soonest first; without a time last, the one that has waited longest first. */
function bySoonest(a: Timed, b: Timed): number {
  const [timeA, timeB] = [effectiveTime(a), effectiveTime(b)];
  if (timeA && timeB) return ts(timeA) - ts(timeB);
  if (timeA || timeB) return timeA ? -1 : 1;
  return ts(a.createdAt) - ts(b.createdAt);
}

const byLatest = (a: Timed, b: Timed) =>
  ts(effectiveTime(b) ?? b.createdAt) - ts(effectiveTime(a) ?? a.createdAt);

/**
 * What staff do next, in order: requests to confirm, what is coming, what to
 * mark completed, and what is over. Empty groups are left out.
 */
export function groupAppointments<T extends Timed>(
  appointments: readonly T[],
  now: number = Date.now(),
): AppointmentGroup<T>[] {
  const ids: AppointmentGroupId[] = ["toConfirm", "upcoming", "past", "closed"];
  return ids
    .map((id) => ({
      id,
      items: appointments
        .filter((appointment) => groupOf(appointment, now) === id)
        .sort(id === "closed" ? byLatest : bySoonest),
    }))
    .filter((group) => group.items.length > 0);
}
