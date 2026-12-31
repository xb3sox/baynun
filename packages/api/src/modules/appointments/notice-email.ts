/**
 * Durable email outbox for appointment notices (issue #211).
 *
 * The notice message row is the outbox entry: `notifyCustomerOfAppointment`
 * stores it `pending` with `next_attempt_at = now` in the staff action's
 * transaction. Every send, the API's right-after-commit attempt and the
 * worker sweep alike, goes through `processNextNoticeEmail`:
 *
 * 1. claim, in a short transaction: lock one due row (`FOR UPDATE SKIP
 *    LOCKED`), settle it as `failed` without sending when it is exhausted,
 *    too old, superseded by a newer notice or has no address any more;
 *    otherwise bump `delivery_attempts`, move `next_attempt_at` ahead by
 *    `EMAIL_LEASE_MS` (the attempt's lease) and commit;
 * 2. send, outside any transaction; the SMTP transport's timeouts end a
 *    send well within the lease, so it is never claimed again while it runs;
 * 3. record: `sent`; or, after the last attempt, `failed` (staff see it in
 *    the inbox); a failure before that stays `pending`, due again after the
 *    backoff. Lease and retry writes are fenced by the attempt number.
 *
 * Delivery is at least once: if the process dies after the mail server
 * accepted the message but before `sent` is written, the lease ends and the
 * next claim sends it again.
 */
import { and, desc, eq, sql } from "@workspace/db";
import {
  appointmentRequest,
  contact,
  conversation,
  dbClockUtc,
  lead,
  message,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { isEmailConfigured, sendEmail } from "@workspace/email/server";
import { logger } from "@workspace/shared/logger";
import { resolveTimeZone } from "@workspace/shared/utils";

import type { AuditTx } from "../audit/service";
import type { AppointmentNews } from "@workspace/email";

export const MAX_EMAIL_ATTEMPTS = 5;
/** Wait before the second attempt after a failed send; doubles after. */
export const EMAIL_RETRY_BASE_MS = 2 * 60_000;
const EMAIL_RETRY_MAX_MS = 60 * 60_000;
/**
 * An attempt owns its row this long. The nodemailer transport times out a
 * stalled connection, greeting or socket well before this.
 */
export const EMAIL_LEASE_MS = 2 * 60_000;
/** A notice older than this is not emailed any more: it would arrive stale. */
export const EMAIL_MAX_AGE_MS = 24 * 60 * 60_000;
const SWEEP_BATCH = 20;
/** Recording `sent` after the mail went out: tries, ~2s in all. */
const SENT_WRITE_TRIES = 3;
const SENT_WRITE_BACKOFF_MS = 650;
const DEFAULT_LOCALE = "en";

type Executor = AuditTx | typeof db;

export interface NoticeEmailDependencies {
  /** Defaults to the mail provider (`sendEmail`, appointment-notice template). */
  send?: (email: NoticeEmail) => Promise<void>;
  /** Defaults to `isEmailConfigured`. */
  isConfigured?: () => boolean;
}

export type NoticeEmailResult = "sent" | "retry" | "failed";

export interface NoticeEmailOutcome {
  messageId: string;
  result: NoticeEmailResult;
}

/** Wait before the next attempt after attempt number `attempt` failed. */
export function noticeEmailBackoffMs(attempt: number): number {
  return Math.min(
    EMAIL_RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1),
    EMAIL_RETRY_MAX_MS,
  );
}

/** What a notice tells the customer: the appointment's status and time. */
export function appointmentNoticeKey(
  appointmentId: string,
  status: string,
  at: Date | null,
): string {
  return `${appointmentId}:${status}:${at?.toISOString() ?? ""}`;
}

/** The contact's email, else the conversation's latest lead email. */
export async function customerEmail(
  executor: Executor,
  workspaceId: string,
  appt: { conversationId: string; contactId: string | null },
): Promise<string | null> {
  if (appt.contactId) {
    const [row] = await executor
      .select({ email: contact.email })
      .from(contact)
      .where(
        and(
          eq(contact.id, appt.contactId),
          eq(contact.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    if (row?.email?.trim()) return row.email.trim();
  }
  const [row] = await executor
    .select({ email: lead.email })
    .from(lead)
    .where(
      and(
        eq(lead.conversationId, appt.conversationId),
        eq(lead.workspaceId, workspaceId),
        sql`${lead.email} is not null`,
      ),
    )
    .orderBy(desc(lead.updatedAt))
    .limit(1);
  return row?.email?.trim() || null;
}

interface NoticeEmail {
  to: string;
  body: string;
  locale: string;
  /** Whose appointment it is and when; absent for a status without news. */
  appointment?: AppointmentNews;
}

interface ClaimedEmail extends NoticeEmail {
  messageId: string;
  attempt: number;
}

type Claim =
  | { kind: "send"; email: ClaimedEmail }
  | { kind: "settled"; outcome: NoticeEmailOutcome };

/**
 * Sends at most one due notice email: the given message, else the oldest due
 * one (optionally in one workspace). Null when nothing is due and free, or
 * email is not configured (rows then wait, attempts unspent).
 */
export async function processNextNoticeEmail(
  options: { messageId?: string; workspaceId?: string } = {},
  deps: NoticeEmailDependencies = {},
): Promise<NoticeEmailOutcome | null> {
  if (!(deps.isConfigured ?? isEmailConfigured)()) return null;
  const claim = await claimNoticeEmail(options);
  if (!claim) return null;
  if (claim.kind === "settled") return claim.outcome;

  const { email } = claim;
  const owned = and(
    eq(message.id, email.messageId),
    eq(message.deliveryStatus, "pending"),
    eq(message.deliveryAttempts, email.attempt),
  );
  let sendError: { error: unknown } | null = null;
  try {
    await (deps.send ?? sendNoticeTemplate)(email);
  } catch (error) {
    sendError = { error };
  }

  if (sendError) {
    const last = email.attempt >= MAX_EMAIL_ATTEMPTS;
    const { error } = sendError;
    logger.warn(
      {
        errorName: error instanceof Error ? error.name : "Error",
        messageId: email.messageId,
        attempt: email.attempt,
        final: last,
      },
      "Appointment notice email failed",
    );
    if (last) {
      await failNotice(db, email.messageId, "send_failed", email.attempt);
      return { messageId: email.messageId, result: "failed" };
    }
    await db
      .update(message)
      .set({
        nextAttemptAt: leaseUntil(noticeEmailBackoffMs(email.attempt)),
      })
      .where(owned);
    return { messageId: email.messageId, result: "retry" };
  }

  // Sent stays sent: a late success still wins over a newer claim. The mail
  // went out, so a transient database error must not leave the row pending
  // (the lease would end and the worker would send it again): retry briefly.
  for (let attempt = 1; ; attempt += 1) {
    try {
      await db
        .update(message)
        .set({
          deliveryStatus: "sent",
          nextAttemptAt: null,
          metadata: sql`jsonb_set(${message.metadata}, '{appointmentNotice,outcome}', ${JSON.stringify({ deliveredTo: "email", notReached: null })}::jsonb)`,
        })
        .where(
          and(
            eq(message.id, email.messageId),
            eq(message.deliveryStatus, "pending"),
          ),
        );
      break;
    } catch (error) {
      if (attempt >= SENT_WRITE_TRIES) {
        // At least once: the row stays pending and is sent again later.
        logger.error(
          {
            errorName: error instanceof Error ? error.name : "Error",
            messageId: email.messageId,
          },
          "Appointment notice email sent but not recorded; it may be sent again",
        );
        break;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, SENT_WRITE_BACKOFF_MS * attempt),
      );
    }
  }
  return { messageId: email.messageId, result: "sent" };
}

/** Worker pass: sends due notice emails until none is left or the batch ends. */
export async function sweepNoticeEmails(
  options: { workspaceId?: string; limit?: number } = {},
  deps: NoticeEmailDependencies = {},
): Promise<Record<NoticeEmailResult, number>> {
  const counts: Record<NoticeEmailResult, number> = {
    sent: 0,
    retry: 0,
    failed: 0,
  };
  for (let i = 0; i < (options.limit ?? SWEEP_BATCH); i += 1) {
    const outcome = await processNextNoticeEmail(
      { workspaceId: options.workspaceId },
      deps,
    );
    if (!outcome) break;
    counts[outcome.result] += 1;
  }
  return counts;
}

async function claimNoticeEmail(options: {
  messageId?: string;
  workspaceId?: string;
}): Promise<Claim | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        id: message.id,
        content: message.content,
        metadata: message.metadata,
        attempts: message.deliveryAttempts,
        createdAt: message.createdAt,
        conversationId: message.conversationId,
        workspaceId: conversation.workspaceId,
        store: organization.name,
        workspaceTimeZone: organization.timeZone,
        tooOld: sql<boolean>`${message.createdAt} < ${dbClockUtc()} - make_interval(secs => ${EMAIL_MAX_AGE_MS / 1000})`,
      })
      .from(message)
      .innerJoin(conversation, eq(conversation.id, message.conversationId))
      .innerJoin(organization, eq(organization.id, conversation.workspaceId))
      .where(
        and(
          eq(message.deliveryStatus, "pending"),
          sql`${message.nextAttemptAt} <= ${dbClockUtc()}`,
          options.messageId ? eq(message.id, options.messageId) : undefined,
          options.workspaceId
            ? eq(conversation.workspaceId, options.workspaceId)
            : undefined,
        ),
      )
      .orderBy(message.nextAttemptAt, message.id)
      .limit(1)
      .for("update", { of: message, skipLocked: true });
    if (!row) return null;

    const settle = async (code: string): Promise<Claim> => {
      await failNotice(tx, row.id, code);
      return {
        kind: "settled",
        outcome: { messageId: row.id, result: "failed" },
      };
    };
    const notice = row.metadata?.appointmentNotice as
      | {
          appointmentRequestId?: string;
          channel?: string;
          language?: string;
          key?: string;
        }
      | undefined;
    if (notice?.channel !== "email" || !notice.appointmentRequestId) {
      return settle("not_an_email_notice");
    }
    // A crash during the last attempt: its lease ended, nothing is left.
    if (row.attempts >= MAX_EMAIL_ATTEMPTS) return settle("send_failed");
    if (row.tooOld) return settle("stale_pending");

    // Only the latest notice for the appointment goes out: confirm(T) still
    // retrying must not reach the customer after a later reschedule(T2).
    const [latest] = await tx
      .select({ id: message.id })
      .from(message)
      .where(
        and(
          eq(message.conversationId, row.conversationId),
          sql`${message.metadata} -> 'appointmentNotice' ->> 'appointmentRequestId' = ${notice.appointmentRequestId}`,
        ),
      )
      .orderBy(desc(message.createdAt), desc(message.id))
      .limit(1);
    if (latest?.id !== row.id) return settle("superseded");

    const [appt] = await tx
      .select({
        contactId: appointmentRequest.contactId,
        status: appointmentRequest.status,
        confirmedAt: appointmentRequest.confirmedAt,
        service: appointmentRequest.service,
        timeZone: appointmentRequest.timezone,
      })
      .from(appointmentRequest)
      .where(
        and(
          eq(appointmentRequest.id, notice.appointmentRequestId),
          eq(appointmentRequest.workspaceId, row.workspaceId),
        ),
      )
      .limit(1);
    // The appointment changed since (e.g. cancelled while email was off, so
    // no newer notice exists): this one would tell the customer the past.
    if (
      !appt ||
      appointmentNoticeKey(
        notice.appointmentRequestId,
        appt.status,
        appt.confirmedAt,
      ) !== notice.key
    ) {
      return settle("superseded");
    }

    // The address is read at send time, never stored on the message.
    const to = await customerEmail(tx, row.workspaceId, {
      conversationId: row.conversationId,
      contactId: appt.contactId,
    });
    if (!to) return settle("no_address");

    const attempt = row.attempts + 1;
    await tx
      .update(message)
      .set({
        deliveryAttempts: attempt,
        nextAttemptAt: leaseUntil(EMAIL_LEASE_MS),
      })
      .where(eq(message.id, row.id));
    return {
      kind: "send",
      email: {
        messageId: row.id,
        attempt,
        to,
        body: row.content,
        locale: notice.language ?? DEFAULT_LOCALE,
        ...(isNews(appt.status) && {
          appointment: {
            store: row.store,
            status: appt.status,
            service: appt.service,
            at: appt.confirmedAt?.toISOString() ?? null,
            timeZone: resolveTimeZone(appt.timeZone, row.workspaceTimeZone),
          },
        }),
      },
    };
  });
}

/**
 * Marks a notice `failed` (the inbox shows it) with the reason. With
 * `attempt`, only while that attempt still owns the row.
 */
async function failNotice(
  executor: Executor,
  messageId: string,
  code: string,
  attempt?: number,
): Promise<void> {
  const deliveryError = {
    code,
    message: "The appointment notice email could not be sent",
    providerCode: null,
    source: "system",
    at: new Date().toISOString(),
  };
  const outcome = { deliveredTo: null, notReached: "send_failed" };
  await executor
    .update(message)
    .set({
      deliveryStatus: "failed",
      nextAttemptAt: null,
      metadata: sql`jsonb_set(coalesce(${message.metadata}, '{}'::jsonb) || jsonb_build_object('deliveryError', ${JSON.stringify(deliveryError)}::jsonb), '{appointmentNotice,outcome}', ${JSON.stringify(outcome)}::jsonb)`,
    })
    .where(
      and(
        eq(message.id, messageId),
        eq(message.deliveryStatus, "pending"),
        attempt === undefined
          ? undefined
          : eq(message.deliveryAttempts, attempt),
      ),
    );
}

/** The database clock (UTC) `ms` from now. */
const leaseUntil = (ms: number) =>
  sql`${dbClockUtc()} + make_interval(secs => ${ms / 1000})`;

const NEWS = [
  "confirmed",
  "rescheduled",
  "rejected",
  "cancelled",
] as const satisfies readonly AppointmentNews["status"][];

const isNews = (status: string): status is AppointmentNews["status"] =>
  NEWS.some((news) => news === status);

async function sendNoticeTemplate(email: NoticeEmail): Promise<void> {
  await sendEmail({
    to: email.to,
    template: "appointment-notice",
    locale: email.locale,
    variables: { body: email.body, appointment: email.appointment },
  });
}
