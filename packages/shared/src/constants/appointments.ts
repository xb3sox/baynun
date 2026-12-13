/**
 * Appointment request statuses and the staff transition table. One source for
 * the API (which enforces it, illegal moves are a 409) and the dashboard
 * (which only uses it to enable the right buttons). The API tests assert the
 * statuses match the database enum.
 */
export const APPOINTMENT_STATUSES = [
  "requested",
  "confirmed",
  "rescheduled",
  "rejected",
  "cancelled",
  "completed",
] as const;

export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const APPOINTMENT_TRANSITIONS = {
  confirm: { from: ["requested", "rescheduled"], to: "confirmed" },
  reschedule: {
    from: ["requested", "confirmed", "rescheduled"],
    to: "rescheduled",
  },
  reject: { from: ["requested"], to: "rejected" },
  cancel: { from: ["requested", "confirmed", "rescheduled"], to: "cancelled" },
  complete: { from: ["confirmed", "rescheduled"], to: "completed" },
} as const satisfies Record<
  string,
  { from: readonly AppointmentStatus[]; to: AppointmentStatus }
>;

export type AppointmentAction = keyof typeof APPOINTMENT_TRANSITIONS;

/**
 * The platform time zone: used when an agent has no valid business-hours
 * zone, and when a stored appointment zone is not a valid IANA id.
 */
export const DEFAULT_TIME_ZONE = "Asia/Riyadh";

/** Statuses that hold a time slot (the double-confirm guard looks at these). */
export const SLOT_HOLDING_APPOINTMENT_STATUSES = [
  "confirmed",
  "rescheduled",
] as const satisfies readonly AppointmentStatus[];

/** How a staff action's customer notice went (none for `complete`). */
export type AppointmentNoticeChannel =
  | "widget"
  | "whatsapp"
  | "telegram"
  | "email";
export type AppointmentNoticeNotReached =
  | "outside_window"
  | "no_channel"
  | "send_failed";

export interface AppointmentNoticeOutcome {
  deliveredTo: AppointmentNoticeChannel | null;
  notReached: AppointmentNoticeNotReached | null;
  /** The same notice was already sent for this status and time. */
  repeated: boolean;
  /** Stored and queued, not yet confirmed sent (a repeat while in flight). */
  pending: boolean;
}
