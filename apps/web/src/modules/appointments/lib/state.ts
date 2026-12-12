import {
  APPOINTMENT_STATUSES,
  APPOINTMENT_TRANSITIONS,
} from "@workspace/shared/constants";

import type {
  AppointmentAction,
  AppointmentStatus,
} from "@workspace/shared/constants";
import type { StatusTone } from "~/modules/common/records/status-badge";

export { APPOINTMENT_STATUSES };
export type { AppointmentAction, AppointmentStatus };

/** Open requests read as "info", a moved slot as "warning" (#289). */
const STATUS_TONE = {
  requested: "info",
  confirmed: "success",
  rescheduled: "warning",
  rejected: "danger",
  cancelled: "neutral",
  completed: "neutral",
} satisfies Record<AppointmentStatus, StatusTone>;

export function appointmentStatusTone(status: AppointmentStatus): StatusTone {
  return STATUS_TONE[status];
}

/** The order buttons appear in. */
export const APPOINTMENT_ACTIONS = [
  "confirm",
  "reschedule",
  "reject",
  "cancel",
  "complete",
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

/** The row's inline primary action per status (the forward move): confirm a
 * request, complete a confirmed slot. Everything else folds into the
 * overflow menu (#289). */
const PRIMARY_BY_STATUS: Partial<Record<AppointmentStatus, AppointmentAction>> =
  {
    requested: "confirm",
    rescheduled: "confirm",
    confirmed: "complete",
  };

export function primaryAction(
  status: AppointmentStatus,
): AppointmentAction | undefined {
  const action = PRIMARY_BY_STATUS[status];
  return action && allowedActions(status)[action] ? action : undefined;
}

/** The allowed staff actions that are not the primary, in display order. */
export function overflowActions(
  status: AppointmentStatus,
): AppointmentAction[] {
  const allowed = allowedActions(status);
  const primary = primaryAction(status);
  return APPOINTMENT_ACTIONS.filter(
    (action) => allowed[action] && action !== primary,
  );
}

/**
 * Until staff confirm, it is only a request. "Rescheduled" also stays a
 * request: nobody has told the customer yet.
 */
export function isConfirmedAppointment(status: AppointmentStatus): boolean {
  return status === "confirmed" || status === "completed";
}

/** Open requests are the ones staff still have to deal with. */
export function isOpenAppointment(status: AppointmentStatus): boolean {
  return (
    status === "requested" || status === "confirmed" || status === "rescheduled"
  );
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

/**
 * Confirm is one click only for a time staff already set (a reschedule).
 * Otherwise staff confirm or adjust the time in the picker; the API never
 * confirms the AI-read time implicitly.
 */
export function canConfirmDirectly(appointment: Timed): boolean {
  return appointment.confirmedAt !== null;
}

export type AppointmentGroupId = "upcoming" | "noTime" | "earlier";

export interface AppointmentGroup<T> {
  id: AppointmentGroupId;
  items: T[];
}

const ts = (value: string) => new Date(value).getTime();

/**
 * Upcoming open requests first (soonest first), then open requests with no
 * parsed time (oldest first, they have waited longest), then everything else
 * (past or closed, most recent first). Empty groups are left out.
 */
export function groupAppointments<T extends Timed>(
  appointments: readonly T[],
  now: number = Date.now(),
): AppointmentGroup<T>[] {
  const upcoming: T[] = [];
  const noTime: T[] = [];
  const earlier: T[] = [];
  for (const appointment of appointments) {
    const time = effectiveTime(appointment);
    if (!isOpenAppointment(appointment.status)) earlier.push(appointment);
    else if (time === null) noTime.push(appointment);
    else if (ts(time) >= now) upcoming.push(appointment);
    else earlier.push(appointment);
  }
  const timeOf = (a: T) => ts(effectiveTime(a) ?? a.createdAt);
  upcoming.sort((a, b) => timeOf(a) - timeOf(b));
  noTime.sort((a, b) => ts(a.createdAt) - ts(b.createdAt));
  earlier.sort((a, b) => timeOf(b) - timeOf(a));
  const groups: AppointmentGroup<T>[] = [
    { id: "upcoming", items: upcoming },
    { id: "noTime", items: noTime },
    { id: "earlier", items: earlier },
  ];
  return groups.filter((group) => group.items.length > 0);
}
