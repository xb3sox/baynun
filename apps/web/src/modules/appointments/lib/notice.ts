import type {
  AppointmentNoticeChannel,
  AppointmentNoticeNotReached,
  AppointmentNoticeOutcome,
} from "@workspace/shared/constants";

export type NoticeFeedbackKey =
  | "notice.alreadyTold"
  | "notice.pending.whatsapp"
  | "notice.pending.telegram"
  | "notice.pending.email"
  | `notice.deliveredTo.${AppointmentNoticeChannel}`
  | `notice.notReached.${AppointmentNoticeNotReached}`;

/**
 * What staff are told about the customer notice of an action (issue #145):
 * a translation key under `appointments.notice` and the toast type. Null when
 * the action has no notice (`complete`).
 */
export function noticeFeedback(outcome: AppointmentNoticeOutcome | null): {
  key: NoticeFeedbackKey;
  type: "success" | "warning";
} | null {
  if (!outcome) return null;
  if (
    outcome.pending &&
    outcome.deliveredTo &&
    outcome.deliveredTo !== "widget"
  ) {
    return { key: `notice.pending.${outcome.deliveredTo}`, type: "success" };
  }
  if (outcome.deliveredTo) {
    return {
      key: outcome.repeated
        ? "notice.alreadyTold"
        : `notice.deliveredTo.${outcome.deliveredTo}`,
      type: "success",
    };
  }
  return {
    key: `notice.notReached.${outcome.notReached ?? "no_channel"}`,
    type: "warning",
  };
}

/** The reply window of the thread, as the inbox tells it. */
interface WhatsAppThread {
  windowOpen: boolean;
  optedOut: boolean;
}

interface NoticeTemplate {
  status: string;
  appointmentNotice: string | null;
  variableCount: number;
}

/**
 * Whether a WhatsApp customer hears of an action, by the API's own rules
 * (`customer-notice.ts`): in the reply window always; after it only through the
 * approved template set for the action, which a rejection has none of.
 * Undefined when that cannot be told from here.
 */
export function willReachOnWhatsApp(
  thread: WhatsAppThread,
  action: "confirm" | "reschedule" | "reject" | "cancel",
  /** Of the thread's number; undefined when they are not known. */
  templates: readonly NoticeTemplate[] | undefined,
  /** The template's values, in its own order: time, zone, service. */
  { hasTime, hasService }: { hasTime: boolean; hasService: boolean },
): boolean | undefined {
  if (thread.windowOpen) return true;
  if (thread.optedOut || action === "reject") return false;
  if (!templates) return undefined;
  const values = hasTime ? (hasService ? 3 : 2) : 0;
  const mapped = templates.filter(
    ({ status, appointmentNotice }) =>
      status === "approved" && appointmentNotice === action,
  );
  // With several languages the API picks one: they have to agree.
  const canFill = new Set(
    mapped.map(({ variableCount }) => variableCount <= values),
  );
  if (!canFill.has(true)) return false;
  return canFill.has(false) ? undefined : true;
}

/** Where the dialog says the customer will be told, by conversation channel. */
export function dialogNoticeKey(
  channel: string | undefined,
):
  | "dialog.notice.widget"
  | "dialog.notice.whatsapp"
  | "dialog.notice.telegram"
  | "dialog.notice.other" {
  switch (channel) {
    case "widget":
    case "hosted":
    case "playground":
      return "dialog.notice.widget";
    case "whatsapp":
      return "dialog.notice.whatsapp";
    case "telegram":
      return "dialog.notice.telegram";
    default:
      return "dialog.notice.other";
  }
}
