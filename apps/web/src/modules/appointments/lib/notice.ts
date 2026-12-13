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
