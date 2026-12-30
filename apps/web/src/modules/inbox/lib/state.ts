/**
 * Pure inbox UI rules. The action table mirrors the handoff state machine in
 * `packages/api/src/modules/escalation/handoff.ts` (plus the inbox-only
 * narrowing in `inbox/service.ts`): the server stays the authority, this only
 * decides which buttons are enabled.
 */
export type ConversationStatus =
  | "active"
  | "waiting"
  | "human_handling"
  | "escalated"
  | "closed";

export const INBOX_VIEWS = [
  "waiting",
  "open",
  "mine",
  "unassigned",
  "closed",
] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];

/** The server caps view counts at 100 (the Closed view); show that as "99+". */
export function viewCountLabel(count: number): string {
  return count > 99 ? "99+" : String(count);
}

export type HandlingState = "ai" | "waiting" | "human" | "external" | "closed";

export function handlingStateOf(status: ConversationStatus): HandlingState {
  switch (status) {
    case "active":
      return "ai";
    case "waiting":
      return "waiting";
    case "human_handling":
      return "human";
    case "escalated":
      return "external";
    case "closed":
      return "closed";
  }
}

export interface ConversationActions {
  takeover: boolean;
  resumeAi: boolean;
  resolve: boolean;
  reopen: boolean;
}

/**
 * Chatwoot Agent Bot threads (#525) are taken over and answered in Chatwoot:
 * the API refuses a takeover or a reply here (`conversation.chatwoot_managed`).
 */
function isChatwoot(channel: string | undefined): boolean {
  return channel === "chatwoot";
}

export function actionsFor(
  status: ConversationStatus,
  channel?: string,
): ConversationActions {
  return {
    takeover:
      !isChatwoot(channel) && (status === "active" || status === "waiting"),
    resumeAi: status === "waiting" || status === "human_handling",
    resolve:
      status === "active" ||
      status === "waiting" ||
      status === "human_handling",
    reopen: status === "closed",
  };
}

export type ThreadAction =
  | "takeover"
  | "resume-ai"
  | "resolve"
  | "reopen"
  | "assign-me";

export interface ThreadActionLayout {
  /** The one button in the header. Filled only for `takeover`. */
  primary: ThreadAction | null;
  /** More buttons beside it: none today. */
  visible: ThreadAction[];
  /** Everything else, in the "..." menu. */
  overflow: ThreadAction[];
}

/**
 * The thread header's one next step (#288): take over while the agent answers
 * or a customer waits, give back while a teammate answers, reopen when
 * resolved. Resolve is never that button: it lives in the menu.
 */
export function threadActionLayout(
  actions: ConversationActions,
  assignedToMe: boolean,
): ThreadActionLayout {
  const primary = actions.takeover
    ? "takeover"
    : actions.resumeAi
      ? "resume-ai"
      : actions.reopen
        ? "reopen"
        : null;
  const menu = (
    [
      ["resolve", actions.resolve],
      ["resume-ai", actions.resumeAi],
      ["assign-me", !assignedToMe],
    ] as const
  )
    .filter(([action, applies]) => applies && action !== primary)
    .map(([action]) => action);
  return { primary, visible: [], overflow: menu };
}

export type StatusSentence =
  | "ai"
  | "waiting"
  | "mine"
  | "other"
  | "human"
  | "external"
  | "closed";

/**
 * Who answers now, as the sentence under the customer's name: `mine` is the
 * reader, `other` a named teammate, `human` a teammate without a name.
 */
export function statusSentence(
  conversation: {
    status: ConversationStatus;
    assignee: { id: string | null } | null;
  },
  currentUserId: string | undefined,
): StatusSentence {
  const state = handlingStateOf(conversation.status);
  const assigneeId = conversation.assignee?.id;
  if (state !== "human" || !assigneeId) return state;
  return assigneeId === currentUserId ? "mine" : "other";
}

const HANDOVER_REASONS = [
  "user_request",
  "frustration_detected",
  "unsupported_query",
] as const;
export type HandoverReason = (typeof HANDOVER_REASONS)[number];

/**
 * Why the agent asked for a person, when the stored reason is one we can say
 * in words. Anything else (`chatwoot:open`) is null and never shown.
 */
export function handoverReasonKey(
  reason: string | null | undefined,
): HandoverReason | null {
  return HANDOVER_REASONS.find((known) => known === reason) ?? null;
}

export type ReplyAccess =
  /** Staff may reply now. */
  | "allowed"
  /** Replying takes the conversation over first (waiting for a human). */
  | "takeover"
  /** AI answers; take over before replying. */
  | "blocked_ai"
  | "blocked_closed"
  | "blocked_external"
  /** A child ticket (issue #518): the customer is answered on its parent. */
  | "blocked_child"
  /** Chatwoot answers this conversation: reply there. */
  | "blocked_chatwoot";

export function replyAccessFor(
  status: ConversationStatus,
  {
    channel,
    childTicket = false,
  }: { channel?: string; childTicket?: boolean } = {},
): ReplyAccess {
  if (isChatwoot(channel)) return "blocked_chatwoot";
  if (childTicket) return "blocked_child";
  switch (status) {
    case "human_handling":
      return "allowed";
    case "waiting":
      return "takeover";
    case "active":
      return "blocked_ai";
    case "closed":
      return "blocked_closed";
    case "escalated":
      return "blocked_external";
  }
}

/** Contact name, then email, phone, thread title, and finally a fallback. */
export function contactLabel(
  conversation: {
    contact: {
      name: string | null;
      email: string | null;
      phone: string | null;
    } | null;
    title: string | null;
  },
  fallback: string,
): string {
  const c = conversation.contact;
  return (
    c?.name?.trim() ||
    c?.email?.trim() ||
    c?.phone?.trim() ||
    conversation.title?.trim() ||
    fallback
  );
}

export type InboxErrorKey =
  | "errorForbidden"
  | "errorConflict"
  | "errorNotHumanHandled"
  | "errorChatwoot"
  | "errorNotFound"
  | "errorInvalidAssignee"
  | "errorWindowClosed"
  | "errorMetaWindowClosed"
  | "errorOptedOut"
  | "errorTemplate"
  | "errorLabelConflict"
  | "errorCannedConflict"
  | "errorSlaConflict"
  | "errorExportTooLarge"
  | "errorTranslationOff"
  | "errorTranslationNoLanguage"
  | "errorTranslationUnknownLanguage"
  | "errorTranslationFailed"
  | "errorTranslationUnavailable"
  | "errorSpendCap"
  | "errorQuota"
  | "errorEmailUnconfirmed"
  | TicketErrorKey
  | "errorGeneric";

/** Auto-translate (issue #516) failures, by API error code. */
const TRANSLATION_ERROR_KEYS: Record<string, InboxErrorKey> = {
  "translation.disabled": "errorTranslationOff",
  "translation.no_language": "errorTranslationNoLanguage",
  "translation.customer_language_unknown": "errorTranslationUnknownLanguage",
  "translation.failed": "errorTranslationFailed",
  "translation.unavailable": "errorTranslationUnavailable",
  "abuse.spend_cap_exceeded": "errorSpendCap",
  "billing.message_quota_exceeded": "errorQuota",
};

/** Merge, child ticket and custom status refusals (issue #518). */
type TicketErrorKey =
  | "errorMergeContact"
  | "errorAlreadyMerged"
  | "errorMergeChild"
  | "errorMergeEscalated"
  | "errorChildOfChild"
  | "errorChildTicketReply"
  | "errorStatusConflict"
  | "errorStatusLimit";

const TICKET_ERRORS: ReadonlyMap<string, TicketErrorKey> = new Map<
  string,
  TicketErrorKey
>([
  ["inbox.merge_contact_mismatch", "errorMergeContact"],
  ["inbox.already_merged", "errorAlreadyMerged"],
  ["inbox.merge_child_ticket", "errorMergeChild"],
  ["inbox.merge_escalated", "errorMergeEscalated"],
  ["inbox.child_of_child", "errorChildOfChild"],
  ["conversation.child_ticket", "errorChildTicketReply"],
  ["custom_status.name_conflict", "errorStatusConflict"],
  ["custom_status.limit", "errorStatusLimit"],
]);

/**
 * Someone else replied after this user opened the thread (issue #517): the
 * composer asks before sending, so it is never a toast.
 */
export function isReplyCollision(error: { code?: string }): boolean {
  return error.code === "inbox.reply_collision";
}

/** Maps an API failure to a translation key in the `inbox.*` namespace. */
export function errorKeyFor(error: {
  status?: number;
  code?: string;
}): InboxErrorKey {
  const ticketError = TICKET_ERRORS.get(error.code ?? "");
  if (ticketError) return ticketError;
  if (error.code === "conversation.not_human_handled") {
    return "errorNotHumanHandled";
  }
  if (error.code === "conversation.chatwoot_managed") return "errorChatwoot";
  if (error.code === "inbox.invalid_assignee") return "errorInvalidAssignee";
  if (error.code && Object.hasOwn(TRANSLATION_ERROR_KEYS, error.code)) {
    return TRANSLATION_ERROR_KEYS[error.code] ?? "errorGeneric";
  }
  if (error.code === "whatsapp.outside_service_window") {
    return "errorWindowClosed";
  }
  if (error.code === "meta.outside_service_window") {
    return "errorMetaWindowClosed";
  }
  if (error.code === "whatsapp.contact_opted_out") return "errorOptedOut";
  if (error.code === "email.delivery_unconfirmed") {
    return "errorEmailUnconfirmed";
  }
  if (error.code === "label.name_conflict") return "errorLabelConflict";
  if (error.code === "canned_response.title_conflict") {
    return "errorCannedConflict";
  }
  if (error.code === "sla.name_conflict") return "errorSlaConflict";
  if (error.code === "inbox.export_too_large" || error.status === 413) {
    return "errorExportTooLarge";
  }
  if (
    error.code === "whatsapp.template_not_approved" ||
    error.code === "whatsapp.template_parameters"
  ) {
    return "errorTemplate";
  }
  switch (error.status) {
    case 403:
      return "errorForbidden";
    case 404:
      return "errorNotFound";
    case 409:
      return "errorConflict";
    default:
      return "errorGeneric";
  }
}

export type SystemEventKey =
  | "handoff"
  | "external"
  | "takeover"
  | "resumeAi"
  | "resolve"
  | "reopen"
  | "reopenStaff"
  | "reopenMerged";

/** System events are stored in English by the API; localize the known ones. */
const SYSTEM_EVENTS: Record<string, SystemEventKey> = {
  "Handoff requested: waiting for a teammate. AI replies paused.": "handoff",
  "Handed off to the external support inbox. AI replies paused.": "external",
  "A teammate took over the conversation. AI replies paused.": "takeover",
  "AI replies resumed.": "resumeAi",
  "Conversation resolved.": "resolve",
  "Conversation reopened by a new visitor message. AI replies resumed.":
    "reopen",
  "Conversation reopened by a teammate. AI replies resumed.": "reopenStaff",
  "Merged conversation reopened by a new visitor message: waiting for a teammate. AI replies paused.":
    "reopenMerged",
};

/**
 * Older staff reopens were stored with the visitor-reopen text, but they carry
 * the staff user in `senderRef` (visitor reopens have none), so that is what
 * tells them apart.
 */
export function systemEventKey(
  content: string,
  senderRef: string | null,
): SystemEventKey | undefined {
  const key = SYSTEM_EVENTS[content];
  return key === "reopen" && senderRef ? "reopenStaff" : key;
}

/** What decides whether a failed reply on a push channel may be re-sent. */
export interface DeliveryThreadInfo {
  windowOpen: boolean;
  optedOut: boolean;
}

/** The WhatsApp part of a thread, as `GET /inbox/conversations/:id` returns it. */
export interface WhatsAppThreadInfo extends DeliveryThreadInfo {
  connectionId: string;
}

/** Telegram has no reply window and no opt-out: a failed reply can be re-sent. */
export const TELEGRAM_THREAD: DeliveryThreadInfo = {
  windowOpen: true,
  optedOut: false,
};

/** Email has no reply window either: a failed email can be re-sent. */
export const EMAIL_THREAD: DeliveryThreadInfo = {
  windowOpen: true,
  optedOut: false,
};

/**
 * The Messenger or Instagram part of a thread (issue #107): Meta's 24h
 * window, and no opt-out.
 */
export interface MetaThreadInfo {
  platform: "messenger" | "instagram";
  windowOpen: boolean;
}

/** The delivery rules of a thread, or null when its replies are not pushed. */
export function deliveryThreadOf(conversation: {
  channel: string;
  whatsapp: WhatsAppThreadInfo | null;
  meta?: MetaThreadInfo | null;
}): DeliveryThreadInfo | null {
  if (conversation.whatsapp) return conversation.whatsapp;
  if (conversation.meta) {
    return { windowOpen: conversation.meta.windowOpen, optedOut: false };
  }
  if (conversation.channel === "email") return EMAIL_THREAD;
  return conversation.channel === "telegram" ? TELEGRAM_THREAD : null;
}

/** Whose failure reasons a thread's failed reply is explained with. */
export function deliveryProviderOf(
  channel: string | undefined,
): "whatsapp" | "telegram" | "meta" | "email" {
  if (channel === "telegram" || channel === "email") return channel;
  return channel === "messenger" || channel === "instagram"
    ? "meta"
    : "whatsapp";
}

/**
 * What the public composer offers: a free-form reply, or (WhatsApp, 24h
 * window closed) only an approved template. Meta refuses free-form text
 * outside the window, and the API answers 409 for it.
 */
export function composerModeFor(
  whatsapp: WhatsAppThreadInfo | null | undefined,
): "reply" | "template" {
  return whatsapp && !whatsapp.windowOpen ? "template" : "reply";
}

const FAILURE_REASONS = {
  outside_service_window: "outsideWindow",
  contact_opted_out: "optedOut",
  delivery_unconfirmed: "unconfirmed",
  invalid_recipient: "invalidRecipient",
  access_token_invalid: "credentials",
  access_token_missing: "credentials",
  permission_denied: "credentials",
  connection_disabled: "connection",
  connection_not_found: "connection",
  simulator_not_allowed: "connection",
  rate_limited: "rateLimited",
  stale_pending: "stale",
} as const;

export type FailureReasonKey =
  | (typeof FAILURE_REASONS)[keyof typeof FAILURE_REASONS]
  | "generic";

/** Translation key (under `inbox.failure`) for a stored delivery error code. */
export function failureReasonKey(
  code: string | null | undefined,
): FailureReasonKey {
  return code && Object.hasOwn(FAILURE_REASONS, code)
    ? FAILURE_REASONS[code as keyof typeof FAILURE_REASONS]
    : "generic";
}

const TELEGRAM_FAILURE_REASONS = {
  blocked: "blocked",
  unauthorized: "credentials",
  channel_disconnected: "connection",
  rate_limited: "rateLimited",
  delivery_unconfirmed: "unconfirmed",
  bad_request: "rejected",
  empty_message: "rejected",
} as const;

export type TelegramFailureReasonKey =
  | (typeof TELEGRAM_FAILURE_REASONS)[keyof typeof TELEGRAM_FAILURE_REASONS]
  | "generic";

/** Translation key (under `inbox.failure.telegram.reasons`) for a Telegram send. */
export function telegramFailureReasonKey(
  code: string | null | undefined,
): TelegramFailureReasonKey {
  return code && Object.hasOwn(TELEGRAM_FAILURE_REASONS, code)
    ? TELEGRAM_FAILURE_REASONS[code as keyof typeof TELEGRAM_FAILURE_REASONS]
    : "generic";
}

const META_FAILURE_REASONS = {
  outside_service_window: "outsideWindow",
  recipient_unavailable: "unavailable",
  unauthorized: "credentials",
  permission_denied: "credentials",
  channel_disconnected: "connection",
  simulator_not_allowed: "connection",
  rate_limited: "rateLimited",
  delivery_unconfirmed: "unconfirmed",
  bad_request: "rejected",
  empty_message: "rejected",
} as const;

export type MetaFailureReasonKey =
  | (typeof META_FAILURE_REASONS)[keyof typeof META_FAILURE_REASONS]
  | "generic";

/**
 * Translation key (under `inbox.failure.meta.reasons`) for a Messenger or
 * Instagram send.
 */
export function metaFailureReasonKey(
  code: string | null | undefined,
): MetaFailureReasonKey {
  return code && Object.hasOwn(META_FAILURE_REASONS, code)
    ? META_FAILURE_REASONS[code as keyof typeof META_FAILURE_REASONS]
    : "generic";
}

const EMAIL_FAILURE_REASONS = {
  refused: "refused",
  delivery_unconfirmed: "unconfirmed",
  channel_disconnected: "connection",
  no_recipient: "noRecipient",
  stale_pending: "stale",
  bounced_address: "bouncedAddress",
  bounced_blocked: "bouncedBlocked",
  bounced: "bounced",
} as const;

export type EmailFailureReasonKey =
  | (typeof EMAIL_FAILURE_REASONS)[keyof typeof EMAIL_FAILURE_REASONS]
  | "generic";

/** Translation key (under `inbox.failure.email.reasons`) for an email reply. */
export function emailFailureReasonKey(
  code: string | null | undefined,
): EmailFailureReasonKey {
  return code && Object.hasOwn(EMAIL_FAILURE_REASONS, code)
    ? EMAIL_FAILURE_REASONS[code as keyof typeof EMAIL_FAILURE_REASONS]
    : "generic";
}

/** An appointment notice (issue #211): its email has its own outbox. */
export function isAppointmentNotice(metadata: unknown): boolean {
  return Boolean(
    (metadata as { appointmentNotice?: unknown } | null)?.appointmentNotice,
  );
}

/** `metadata.deliveryError.code` of a stored message, if any. */
export function deliveryErrorCode(metadata: unknown): string | null {
  const error = (metadata as { deliveryError?: { code?: unknown } } | null)
    ?.deliveryError;
  return typeof error?.code === "string" ? error.code : null;
}

/**
 * Retry for a failed WhatsApp, Telegram, Messenger, Instagram or email reply:
 * `confirm` when the provider
 * never confirmed the first send (it may have arrived: the API demands
 * `acceptDuplicateRisk`), none while the API would refuse it now (free-form
 * text with the window closed, a template to an opted-out contact).
 */
export function retryActionFor(
  message: { senderType: string; deliveryStatus: string; metadata: unknown },
  thread: DeliveryThreadInfo | null | undefined,
): "none" | "retry" | "confirm" {
  if (
    !thread ||
    message.deliveryStatus !== "failed" ||
    (message.senderType !== "agent" && message.senderType !== "human")
  )
    return "none";
  // The current rules for this kind of message, whatever failed before:
  // free-form text needs the window open, a template needs consent.
  const isTemplate = Boolean(
    (message.metadata as { whatsappTemplate?: unknown } | null)
      ?.whatsappTemplate,
  );
  if (isTemplate ? thread.optedOut : !thread.windowOpen) return "none";
  return deliveryErrorCode(message.metadata) === "delivery_unconfirmed"
    ? "confirm"
    : "retry";
}

/**
 * A staff reply the visitor's chat has not loaded yet (issue #1025). Known on
 * the website widget and the hosted chat only, and not for an appointment
 * notice that went out by email. A later message from the visitor means the
 * chat was open, also for replies sent before this was recorded.
 */
export function isUnseenByVisitor(
  message: {
    id: string;
    conversationId: string;
    senderType: string;
    deliveryStatus: string;
    metadata: unknown;
  },
  conversation: { id: string; channel: string },
  thread: readonly {
    id: string;
    conversationId: string;
    senderType: string;
  }[],
): boolean {
  const { id, channel } = conversation;
  if (channel !== "widget" && channel !== "hosted") return false;
  // The thread also holds conversations merged into this one: the visitor's
  // chat loads only its own.
  if (message.conversationId !== id) return false;
  if (message.senderType !== "human" || message.deliveryStatus !== "sent")
    return false;
  const notice = (
    message.metadata as { appointmentNotice?: { channel?: unknown } } | null
  )?.appointmentNotice;
  if (notice?.channel === "email") return false;
  const own = thread.filter((item) => item.conversationId === id);
  const index = own.findIndex((item) => item.id === message.id);
  return !own.slice(index + 1).some((item) => item.senderType === "visitor");
}

/** Template preview: filled values replace `{{n}}`, empty ones stay visible. */
export function renderTemplatePreview(body: string, values: string[]): string {
  return body.replace(/\{\{\s*(\d+)\s*\}\}/g, (whole, n: string) => {
    const value = values[Number(n) - 1]?.trim();
    return value ? value : whole;
  });
}
