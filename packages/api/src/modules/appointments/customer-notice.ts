/**
 * Customer notices for staff actions on appointment requests (issue #145).
 *
 * One entry point, `notifyCustomerOfAppointment`, runs inside the staff
 * action's transaction. It stores a customer-visible `human` message (the
 * sender type the widget, hosted chat and WhatsApp outbox already treat as a
 * staff reply) and delivers it on the conversation's channel:
 *
 * - widget / hosted / playground: the stored message is the delivery (the
 *   visitor's next messages read returns it);
 * - Telegram: stored `pending` and pushed to the chat right after the commit
 *   (`deliverPendingTelegramReplies`; a failed push is `failed`, and a later
 *   push of the conversation retries one still `pending`);
 * - WhatsApp: queued through the outbox. Outside the 24-hour window the
 *   approved template the workspace mapped to the action (confirm,
 *   reschedule, cancel; #212) is sent instead. With none, the outbox stores
 *   it `failed` (`outside_service_window`) and the staff action still
 *   succeeds: staff are told the customer was not reached;
 * - any other channel: an email, only when an address is known for the
 *   contact or lead AND email is configured. The stored message is the
 *   outbox entry (`notice-email.ts`): sent right after the commit (no SMTP
 *   inside the row lock) and, after a crash or a failed send, by the worker
 *   with retry. Otherwise nothing is stored ("no channel").
 *
 * Idempotent: the latest notice for the appointment carries a key of
 * (appointment id, resulting status, appointment time). The same key again
 * (a repeated reschedule, a client retry) stores nothing and reports the
 * stored notice's current delivery state; an email still `pending` gets an
 * immediate attempt if one is due (the outbox claim prevents a double send).
 */
import { and, asc, desc, eq, sql } from "@workspace/db";
import {
  agent,
  conversation,
  dbClockUtc,
  message,
  organization,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { isEmailConfigured } from "@workspace/email/server";
import { getTranslation } from "@workspace/i18n/server";
import { logger } from "@workspace/shared/logger";
import { resolveTimeZone } from "@workspace/shared/utils";

import {
  deliverPendingTelegramReplies,
  supersedeTelegramNotices,
} from "../channels/telegram/outbound";
import { sendWhatsAppMessage } from "../whatsapp/outbox";
import {
  APPOINTMENT_TEMPLATE_VARIABLES,
  renderTemplateBody,
} from "../whatsapp/templates";
import { getWhatsAppThreadState } from "../whatsapp/window";
import {
  appointmentNoticeKey,
  customerEmail,
  processNextNoticeEmail,
} from "./notice-email";

export { appointmentNoticeKey };

import type { AuditTx } from "../audit/service";
import type { WhatsAppTemplatePayload } from "../whatsapp/outbox";
import type {
  AppointmentAction,
  AppointmentNoticeChannel,
  AppointmentNoticeOutcome,
} from "@workspace/shared/constants";

export type NoticeAction = Exclude<AppointmentAction, "complete">;

/** Channels whose visitor reads stored messages directly. */
const STORED_READ_CHANNELS = new Set(["widget", "hosted", "playground"]);

const SERVICE_MAX_LENGTH = 80;

/**
 * The appointment's zone when it is a valid IANA id, else the workspace zone
 * (issue #213), else the platform default. The workspace zone is a required
 * argument so a new notice path cannot silently skip it; pass `null` only
 * when no workspace zone is known.
 */
export function resolveNoticeTimeZone(
  zone: string | null | undefined,
  workspaceTimeZone: string | null | undefined,
): string {
  return resolveTimeZone(zone, workspaceTimeZone);
}

/**
 * The appointment time as the customer reads it: weekday, day, month name,
 * year and time in the zone, with the zone's localized name. Gregorian
 * calendar and Latin digits in every language, like the rest of the app.
 */
export function formatNoticeTime(
  at: Date,
  language: string,
  timeZone: string,
): { time: string; zone: string } {
  // English writes the day before the month, as in the rest of the app. A
  // WhatsApp template may be in any other language.
  const locale =
    language === "en" ? "en-GB" : `${language}-u-nu-latn-ca-gregory`;
  const time = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    // Other languages keep their own clock.
    ...(language === "en" || language === "ar" ? { hour12: true } : {}),
  }).format(at);
  // As in the email (`appointmentTime`): "Riyadh time", not "Arabian Standard
  // Time"; in Arabic the runtime names the country.
  const zone =
    language === "en"
      ? `${timeZone.split("/").at(-1)?.replaceAll("_", " ")} time`
      : new Intl.DateTimeFormat(locale, {
          timeZone,
          timeZoneName: "shortGeneric",
        })
          .formatToParts(at)
          .find((part) => part.type === "timeZoneName")?.value;
  return { time, zone: zone ?? timeZone };
}

/** The translated notice text and the language it was resolved in. */
export async function appointmentNoticeText(input: {
  action: NoticeAction;
  /** Agent language, else request locale; undefined → platform default. */
  locale: string | undefined;
  at: Date | null;
  timeZone: string;
  service: string | null;
}): Promise<{ text: string; language: string }> {
  const { t, i18n } = await getTranslation({
    locale: input.locale,
    ns: "common",
  });
  const language = i18n.language;
  const service = input.service?.trim().slice(0, SERVICE_MAX_LENGTH) || null;
  if (input.action === "reject") {
    return { text: t("appointmentNotice.rejected"), language };
  }
  if (input.action === "cancel") {
    return { text: t("appointmentNotice.cancelled"), language };
  }
  // confirm / reschedule always carry a time (the action requires one).
  const { time, zone } = formatNoticeTime(
    input.at ?? new Date(),
    language,
    input.timeZone,
  );
  const base =
    input.action === "confirm"
      ? "appointmentNotice.confirmed"
      : "appointmentNotice.rescheduled";
  return {
    text: service
      ? t(`${base}Service`, { time, zone, service })
      : t(base, { time, zone }),
    language,
  };
}

/**
 * The approved template mapped to this action on the thread's number, filled
 * in, when the 24h window is closed (#212). Prefers the notice's language,
 * else any mapped language. Null (the plain text, refused by the outbox) when
 * the window is open, the contact opted out, nothing is mapped, or a value
 * the template uses is missing (no time on a cancel, no service).
 */
export async function appointmentNoticeTemplate(
  tx: AuditTx,
  input: {
    workspaceId: string;
    conversationId: string;
    action: NoticeAction;
    language: string;
    at: Date | null;
    timeZone: string;
    service: string | null;
  },
): Promise<{
  content: string;
  language: string;
  payload: WhatsAppTemplatePayload;
} | null> {
  // Confirm, reschedule and cancel only: a rejection keeps the plain text.
  const action = input.action === "reject" ? null : input.action;
  if (!action) return null;
  const thread = await getWhatsAppThreadState(
    tx,
    input.workspaceId,
    input.conversationId,
  );
  if (!thread || thread.windowOpen || thread.optedOut) return null;
  const templates = await tx
    .select()
    .from(whatsappTemplate)
    .where(
      and(
        eq(whatsappTemplate.workspaceId, input.workspaceId),
        eq(whatsappTemplate.connectionId, thread.connectionId),
        eq(whatsappTemplate.appointmentNotice, action),
        eq(whatsappTemplate.status, "approved"),
      ),
    )
    .orderBy(asc(whatsappTemplate.languageCode));
  const template =
    templates.find(
      (row) =>
        row.languageCode === input.language ||
        row.languageCode.startsWith(`${input.language}_`),
    ) ?? templates[0];
  if (!template) return null;
  if (template.variableCount > APPOINTMENT_TEMPLATE_VARIABLES.length) {
    return null;
  }

  const language = template.languageCode.split("_")[0] || input.language;
  const when = input.at
    ? formatNoticeTime(input.at, language, input.timeZone)
    : null;
  const values: Record<
    (typeof APPOINTMENT_TEMPLATE_VARIABLES)[number],
    string
  > = {
    time: oneLine(when?.time),
    zone: oneLine(when?.zone),
    service: oneLine(input.service?.slice(0, SERVICE_MAX_LENGTH)),
  };
  const parameters = APPOINTMENT_TEMPLATE_VARIABLES.slice(
    0,
    template.variableCount,
  ).map((name) => values[name]);
  if (parameters.some((value) => !value)) return null;
  return {
    content: renderTemplateBody(template.bodyText, parameters),
    language,
    payload: {
      templateId: template.id,
      name: template.name,
      languageCode: template.languageCode,
      category: template.category,
      parameters,
    },
  };
}

/** A template parameter: no line breaks or tabs (Meta refuses them). */
function oneLine(value: string | null | undefined): string {
  return value?.replace(/\s+/g, " ").trim() ?? "";
}

interface StoredNotice {
  appointmentRequestId: string;
  key: string;
  status: string;
  channel: AppointmentNoticeChannel;
  /** The language the text was resolved in (email locale on a retry). */
  language?: string;
  outcome: Pick<AppointmentNoticeOutcome, "deliveredTo" | "notReached">;
}

export interface CustomerNoticeResult {
  outcome: AppointmentNoticeOutcome;
  /** Email only: sends after the commit and reports the final outcome. */
  afterCommit?: () => Promise<AppointmentNoticeOutcome>;
}

const outcomeOf = (
  deliveredTo: AppointmentNoticeChannel | null,
  notReached: AppointmentNoticeOutcome["notReached"],
): AppointmentNoticeOutcome => ({
  deliveredTo,
  notReached,
  repeated: false,
  pending: false,
});

/**
 * A repeated notice reports the stored message's CURRENT delivery state (the
 * outbox or the email send may have failed or still be in flight since).
 */
function currentOutcome(
  notice: StoredNotice,
  row: {
    deliveryStatus: string;
    metadata: Record<string, unknown> | null;
  },
): AppointmentNoticeOutcome {
  if (row.deliveryStatus === "failed") {
    const code = (row.metadata?.deliveryError as { code?: unknown } | undefined)
      ?.code;
    return {
      ...outcomeOf(
        null,
        notice.channel === "whatsapp" && code === "outside_service_window"
          ? "outside_window"
          : "send_failed",
      ),
      repeated: true,
    };
  }
  return {
    ...outcomeOf(notice.channel, null),
    repeated: true,
    pending: row.deliveryStatus === "pending",
  };
}

export async function notifyCustomerOfAppointment(
  tx: AuditTx,
  input: {
    workspaceId: string;
    staffUserId: string;
    appointment: {
      id: string;
      agentId: string;
      conversationId: string;
      contactId: string | null;
      service: string | null;
      timezone: string;
    };
    action: NoticeAction;
    /** The status the action moved the appointment to. */
    status: string;
    /** The confirmed time after the action (null for reject without one). */
    at: Date | null;
    /** The staff request's locale (second in the language rule). */
    requestLocale?: string;
  },
): Promise<CustomerNoticeResult> {
  const appt = input.appointment;
  const key = appointmentNoticeKey(appt.id, input.status, input.at);

  // Only the latest notice counts: confirm(T) → reschedule(T2) → confirm(T)
  // is a real change the customer must hear about.
  const [latest] = await tx
    .select({
      id: message.id,
      content: message.content,
      deliveryStatus: message.deliveryStatus,
      metadata: message.metadata,
    })
    .from(message)
    .where(
      and(
        eq(message.conversationId, appt.conversationId),
        sql`${message.metadata} -> 'appointmentNotice' ->> 'appointmentRequestId' = ${appt.id}`,
      ),
    )
    .orderBy(desc(message.createdAt), desc(message.id))
    .limit(1);
  const previous = latest?.metadata?.appointmentNotice as
    | StoredNotice
    | undefined;
  if (latest && previous?.key === key) {
    // An email still `pending` (a crash after the commit, a send in flight
    // or backing off): try now if it is due; the outbox claim keeps an
    // in-flight send from going out twice, and the worker retries otherwise.
    if (previous.channel === "email" && latest.deliveryStatus === "pending") {
      return {
        outcome: currentOutcome(previous, latest),
        afterCommit: async () => ({
          ...(await sendNoticeEmailNow(latest.id)),
          repeated: true,
        }),
      };
    }
    // A Telegram notice still `pending` (a crash after the commit): push it.
    if (
      previous.channel === "telegram" &&
      latest.deliveryStatus === "pending"
    ) {
      return {
        outcome: currentOutcome(previous, latest),
        afterCommit: async () => ({
          ...(await pushTelegramNoticeNow(
            input.workspaceId,
            appt.conversationId,
            latest.id,
          )),
          repeated: true,
        }),
      };
    }
    return { outcome: currentOutcome(previous, latest) };
  }
  // A change: an older Telegram notice not pushed yet must not go out.
  await supersedeTelegramNotices(tx, {
    conversationId: appt.conversationId,
    appointmentRequestId: appt.id,
  });

  const [conv] = await tx
    .select({
      channel: conversation.channel,
      language: sql<string | null>`${agent.branding} ->> 'language'`.as(
        "agent_language",
      ),
      workspaceTimeZone: organization.timeZone,
    })
    .from(conversation)
    .innerJoin(organization, eq(organization.id, conversation.workspaceId))
    .innerJoin(
      agent,
      and(
        eq(agent.id, conversation.agentId),
        eq(agent.workspaceId, input.workspaceId),
      ),
    )
    .where(
      and(
        eq(conversation.id, appt.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);
  if (!conv) return { outcome: outcomeOf(null, "no_channel") };

  const channel = noticeChannelOf(conv.channel);
  const email =
    channel === null && isEmailConfigured()
      ? await customerEmail(tx, input.workspaceId, appt)
      : null;
  if (channel === null && !email) {
    return { outcome: outcomeOf(null, "no_channel") };
  }

  const { text, language } = await appointmentNoticeText({
    action: input.action,
    locale: agentLanguage(conv.language) ?? input.requestLocale,
    at: input.at,
    timeZone: resolveNoticeTimeZone(appt.timezone, conv.workspaceTimeZone),
    service: appt.service,
  });

  const template =
    channel === "whatsapp"
      ? await appointmentNoticeTemplate(tx, {
          workspaceId: input.workspaceId,
          conversationId: appt.conversationId,
          action: input.action,
          language,
          at: input.at,
          timeZone: resolveNoticeTimeZone(
            appt.timezone,
            conv.workspaceTimeZone,
          ),
          service: appt.service,
        })
      : null;

  const delivery = channel ?? "email";
  const notice: StoredNotice = {
    appointmentRequestId: appt.id,
    key,
    status: input.status,
    channel: delivery,
    language: template?.language ?? language,
    outcome: { deliveredTo: delivery, notReached: null },
  };
  const [saved] = await tx
    .insert(message)
    .values({
      conversationId: appt.conversationId,
      senderType: "human",
      senderRef: input.staffUserId,
      content: template?.content ?? text,
      deliveryStatus: delivery === "widget" ? "sent" : "pending",
      // An email notice is an outbox entry, due at once.
      ...(delivery === "email" ? { nextAttemptAt: dbClockUtc() } : {}),
      metadata: {
        appointmentNotice: notice,
        // A template send outside the 24h window (#212).
        ...(template ? { whatsappTemplate: template.payload } : {}),
      },
      createdAt: sql`clock_timestamp()`,
    })
    .returning({ id: message.id });
  if (!saved) throw new Error("Failed to store the appointment notice");

  await tx
    .update(conversation)
    .set({ lastMessageAt: sql`clock_timestamp()` })
    .where(
      and(
        eq(conversation.id, appt.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    );

  if (delivery === "whatsapp") {
    const queued = await sendWhatsAppMessage(tx, {
      workspaceId: input.workspaceId,
      messageId: saved.id,
    });
    if (queued.queued) return { outcome: outcomeOf("whatsapp", null) };
    // The outbox stored the message `failed` with the reason; keep the
    // outcome on the notice so a repeat reports the same thing.
    const outcome = outcomeOf(null, "outside_window");
    await setNoticeOutcome(tx, saved.id, outcome);
    return { outcome };
  }

  if (delivery === "telegram") {
    return {
      outcome: outcomeOf("telegram", null),
      afterCommit: () =>
        pushTelegramNoticeNow(input.workspaceId, appt.conversationId, saved.id),
    };
  }

  if (delivery === "email" && email) {
    return {
      outcome: outcomeOf("email", null),
      afterCommit: () => sendNoticeEmailNow(saved.id),
    };
  }

  return { outcome: outcomeOf("widget", null) };
}

/** The channel that delivers a notice itself; null falls back to email. */
function noticeChannelOf(
  channel: string,
): Exclude<AppointmentNoticeChannel, "email"> | null {
  if (STORED_READ_CHANNELS.has(channel)) return "widget";
  if (channel === "whatsapp" || channel === "telegram") return channel;
  return null;
}

function agentLanguage(value: string | null): string | undefined {
  return value === "ar" || value === "en" ? value : undefined;
}

async function setNoticeOutcome(
  tx: AuditTx,
  messageId: string,
  outcome: AppointmentNoticeOutcome,
) {
  const stored = {
    deliveredTo: outcome.deliveredTo,
    notReached: outcome.notReached,
  };
  await tx
    .update(message)
    .set({
      metadata: sql`jsonb_set(${message.metadata}, '{appointmentNotice,outcome}', ${JSON.stringify(stored)}::jsonb)`,
    })
    .where(eq(message.id, messageId));
}

/**
 * The immediate attempt right after the commit, through the same outbox
 * claim as the worker. Never throws: the action already committed, and a
 * notice not sent now stays queued for the worker.
 */
async function sendNoticeEmailNow(
  messageId: string,
): Promise<AppointmentNoticeOutcome> {
  try {
    const done = await processNextNoticeEmail({ messageId });
    if (done?.result === "sent") return outcomeOf("email", null);
    if (done?.result === "failed") return outcomeOf(null, "send_failed");
    if (!done) {
      // Not claimable now: sent or failed meanwhile, in flight, or backing off.
      const [current] = await db
        .select({ deliveryStatus: message.deliveryStatus })
        .from(message)
        .where(eq(message.id, messageId))
        .limit(1);
      if (current?.deliveryStatus === "failed") {
        return outcomeOf(null, "send_failed");
      }
      if (current?.deliveryStatus === "sent") return outcomeOf("email", null);
    }
  } catch (error) {
    logger.warn(
      { errorName: error instanceof Error ? error.name : "Error", messageId },
      "Appointment notice email left to the worker",
    );
  }
  return { ...outcomeOf("email", null), pending: true };
}

/**
 * The push to the Telegram chat right after the commit. Never throws: the
 * action already committed; a notice not pushed now stays `pending` and goes
 * out with the conversation's next push.
 */
async function pushTelegramNoticeNow(
  workspaceId: string,
  conversationId: string,
  messageId: string,
): Promise<AppointmentNoticeOutcome> {
  try {
    await deliverPendingTelegramReplies({ workspaceId, conversationId });
    const [current] = await db
      .select({ deliveryStatus: message.deliveryStatus })
      .from(message)
      .where(eq(message.id, messageId))
      .limit(1);
    if (current?.deliveryStatus === "sent") return outcomeOf("telegram", null);
    if (current?.deliveryStatus === "failed") {
      return outcomeOf(null, "send_failed");
    }
  } catch (error) {
    logger.warn(
      { errorName: error instanceof Error ? error.name : "Error", messageId },
      "Appointment notice left pending for the next Telegram push",
    );
  }
  return { ...outcomeOf("telegram", null), pending: true };
}
