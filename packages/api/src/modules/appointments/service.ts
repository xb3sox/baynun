/**
 * Appointment requests (issue #57). The model's `[[APPT]]` directive creates
 * a REQUEST only; staff move it through the transition table below. Every
 * query is scoped by the workspace id from the route.
 */
import { and, desc, eq, inArray, ne, sql } from "@workspace/db";
import {
  appointmentRequest,
  contact,
  conversation,
  message,
  notification,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  APPOINTMENT_TRANSITIONS,
  HttpStatusCode,
  SLOT_HOLDING_APPOINTMENT_STATUSES,
} from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException, resolveTimeZone } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import { supersedeTelegramNotices } from "../channels/telegram/outbound";
import {
  decodeCreatedCursor,
  encodeCreatedCursor,
  notFound,
} from "../leads/service";
import { sendAppointmentBookedTemplate } from "./booked-template";
import { notifyCustomerOfAppointment } from "./customer-notice";

import type { AuditTx } from "../audit/service";
import type { AppointmentDirective } from "../chat/directives";
import type { StaffActor } from "../leads/service";
import type { CustomerNoticeResult } from "./customer-notice";
import type {
  AppointmentAction,
  AppointmentNoticeOutcome,
} from "@workspace/shared/constants";

type AppointmentRow = typeof appointmentRequest.$inferSelect;
export type AppointmentStatus = AppointmentRow["status"];

/** Staff actions: illegal moves are a 409. The table lives in shared. */
export { APPOINTMENT_TRANSITIONS };
export type { AppointmentAction };

// Conversation timeline entries (staff-only `system` rows). The customer is
// told separately, by `notifyCustomerOfAppointment` (customer-notice.ts).
const SYSTEM_MESSAGES: Record<AppointmentAction, string> = {
  confirm: "Appointment request confirmed",
  reschedule: "Appointment request rescheduled",
  reject: "Appointment request rejected",
  cancel: "Appointment request cancelled",
  complete: "Appointment marked completed",
};

/**
 * Stores the request for an assistant message's `[[APPT]]` directive. The
 * unique source message id makes a replay a no-op (null). On WhatsApp, the
 * template the owner mapped to "appointment booked" goes out (#532).
 */
export async function createAppointmentFromDirective(
  tx: AuditTx,
  input: {
    workspaceId: string;
    agentId: string;
    conversationId: string;
    contactId: string | null;
    sourceMessageId: string;
    timeZone: string;
    appointment: AppointmentDirective;
  },
): Promise<string | null> {
  const appt = input.appointment;
  const [inserted] = await tx
    .insert(appointmentRequest)
    .values({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      conversationId: input.conversationId,
      contactId: input.contactId,
      sourceMessageId: input.sourceMessageId,
      service: appt.service,
      requestedAt: appt.requestedAt,
      requestedTimeText: appt.requestedTimeText,
      timezone: input.timeZone,
      notes: appt.notes,
    })
    .onConflictDoNothing({ target: appointmentRequest.sourceMessageId })
    .returning({ id: appointmentRequest.id });
  if (!inserted) return null;

  await tx.insert(notification).values({
    workspaceId: input.workspaceId,
    type: "appointment",
    title: "New appointment request",
    body: appt.service ?? null,
    resourceRef: inserted.id,
  });
  await recordAuditEvent(
    {
      workspaceId: input.workspaceId,
      actorType: "system",
      action: "appointment.requested",
      resourceType: "appointment_request",
      resourceId: inserted.id,
      diff: {
        conversationId: input.conversationId,
        source: "directive",
        messageId: input.sourceMessageId,
        hasTime: appt.requestedAt !== null,
      },
    },
    tx,
  );
  // In a savepoint: a failing automatic message never loses the request.
  await tx
    .transaction((savepoint) =>
      sendAppointmentBookedTemplate(savepoint, {
        workspaceId: input.workspaceId,
        appointmentId: inserted.id,
        conversationId: input.conversationId,
        service: appt.service ?? null,
        requestedAt: appt.requestedAt,
        requestedTimeText: appt.requestedTimeText ?? null,
        timezone: input.timeZone,
      }),
    )
    .catch((error: unknown) => {
      logger.warn(
        {
          errorName: error instanceof Error ? error.name : "Error",
          appointmentRequestId: inserted.id,
        },
        "Appointment booked template not sent",
      );
    });
  return inserted.id;
}

// ---------------------------------------------------------------------------
// Staff API
// ---------------------------------------------------------------------------

const appointmentSelect = {
  id: appointmentRequest.id,
  agentId: appointmentRequest.agentId,
  conversationId: appointmentRequest.conversationId,
  contactId: appointmentRequest.contactId,
  service: appointmentRequest.service,
  requestedAt: appointmentRequest.requestedAt,
  /**
   * Who read `requestedAt`: every request is created from a chat directive,
   * so a requested time is always the AI's reading of the customer's words,
   * an unverified suggestion staff must check (derived, no column).
   */
  requestedAtSource: sql<
    "ai" | null
  >`case when ${appointmentRequest.requestedAt} is not null then 'ai' end`,
  requestedTimeText: appointmentRequest.requestedTimeText,
  timezone: appointmentRequest.timezone,
  notes: appointmentRequest.notes,
  status: appointmentRequest.status,
  confirmedAt: appointmentRequest.confirmedAt,
  staffUserId: appointmentRequest.staffUserId,
  createdAt: appointmentRequest.createdAt,
  updatedAt: appointmentRequest.updatedAt,
};

/**
 * The zone staff see: the stored zone when valid, else the workspace zone
 * (issue #213), else the platform default.
 */
function withDisplayTimeZone<
  T extends { timezone: string; workspaceTimeZone: string | null },
>({ workspaceTimeZone, ...row }: T): Omit<T, "workspaceTimeZone"> {
  return { ...row, timezone: resolveTimeZone(row.timezone, workspaceTimeZone) };
}

/** The appointment's effective time: confirmed, else requested. */
const appointmentTime = sql`coalesce(${appointmentRequest.confirmedAt}, ${appointmentRequest.requestedAt})`;

export interface ListAppointmentsInput {
  workspaceId: string;
  status?: AppointmentStatus;
  agentId?: string;
  conversationId?: string;
  /** Range on the effective time (confirmed, else requested). */
  from?: Date;
  to?: Date;
  cursor?: string;
  limit: number;
}

export async function listAppointments(input: ListAppointmentsInput) {
  const cursor = input.cursor ? decodeCreatedCursor(input.cursor) : undefined;
  const rows = await db
    .select({
      ...appointmentSelect,
      // The conversation's channel: where the customer notice goes.
      channel: conversation.channel,
      // The row's customer (#289 compact list); a request may predate
      // contact capture, so it can be null.
      contactName: contact.name,
      cursorAt: sql<string>`${appointmentRequest.createdAt}::text`,
      workspaceTimeZone: organization.timeZone,
    })
    .from(appointmentRequest)
    .innerJoin(
      conversation,
      and(
        eq(conversation.id, appointmentRequest.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    )
    .leftJoin(organization, eq(organization.id, appointmentRequest.workspaceId))
    .leftJoin(
      contact,
      and(
        eq(contact.id, appointmentRequest.contactId),
        eq(contact.workspaceId, input.workspaceId),
      ),
    )
    .where(
      and(
        eq(appointmentRequest.workspaceId, input.workspaceId),
        input.status ? eq(appointmentRequest.status, input.status) : undefined,
        input.agentId
          ? eq(appointmentRequest.agentId, input.agentId)
          : undefined,
        input.conversationId
          ? eq(appointmentRequest.conversationId, input.conversationId)
          : undefined,
        input.from
          ? sql`${appointmentTime} >= ${input.from.toISOString()}::timestamptz`
          : undefined,
        input.to
          ? sql`${appointmentTime} < ${input.to.toISOString()}::timestamptz`
          : undefined,
        cursor
          ? sql`(${appointmentRequest.createdAt}, ${appointmentRequest.id}) < (${cursor.at}::timestamp, ${cursor.id})`
          : undefined,
      ),
    )
    .orderBy(desc(appointmentRequest.createdAt), desc(appointmentRequest.id))
    .limit(input.limit + 1);

  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    appointments: page.map(({ cursorAt: _cursorAt, ...row }) =>
      withDisplayTimeZone(row),
    ),
    nextCursor:
      rows.length > input.limit && last
        ? encodeCreatedCursor({ at: last.cursorAt, id: last.id })
        : null,
  };
}

export async function getAppointment(
  workspaceId: string,
  appointmentId: string,
) {
  const [row] = await db
    .select({
      ...appointmentSelect,
      contact: {
        id: contact.id,
        name: contact.name,
        phone: contact.phone,
        email: contact.email,
      },
      conversation: {
        id: conversation.id,
        channel: conversation.channel,
        status: conversation.status,
      },
      workspaceTimeZone: organization.timeZone,
    })
    .from(appointmentRequest)
    .leftJoin(
      contact,
      and(
        eq(contact.id, appointmentRequest.contactId),
        eq(contact.workspaceId, workspaceId),
      ),
    )
    .innerJoin(
      conversation,
      and(
        eq(conversation.id, appointmentRequest.conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .leftJoin(organization, eq(organization.id, appointmentRequest.workspaceId))
    .where(
      and(
        eq(appointmentRequest.id, appointmentId),
        eq(appointmentRequest.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!row) throw notFound("Appointment request");
  return withDisplayTimeZone({
    ...row,
    contact: row.contact?.id ? row.contact : null,
  });
}

export async function applyAppointmentAction(
  actor: StaffActor,
  appointmentId: string,
  action: AppointmentAction,
  body: {
    time?: Date;
    note?: string;
    /** Confirm even though another appointment holds the same time. */
    override?: boolean;
  },
  options: { requestLocale?: string } = {},
): Promise<{
  appointment: Awaited<ReturnType<typeof getAppointment>>;
  /** How the customer was told; null for `complete` (no notice). */
  customerNotice: AppointmentNoticeOutcome | null;
}> {
  const notice = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(appointmentRequest)
      .where(
        and(
          eq(appointmentRequest.id, appointmentId),
          eq(appointmentRequest.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1)
      .for("update");
    if (!row) throw notFound("Appointment request");

    const rule = APPOINTMENT_TRANSITIONS[action];
    if (!(rule.from as readonly string[]).includes(row.status)) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "appointment.invalid_transition",
        message: `Cannot ${action} an appointment request that is ${row.status}`,
      });
    }

    let confirmedAt = row.confirmedAt;
    if (action === "reschedule") {
      if (!body.time) throw timeRequired();
      confirmedAt = body.time;
    } else if (action === "confirm") {
      // The AI-read `requestedAt` is never confirmed implicitly: staff send
      // the time they checked (a staff-set time from a reschedule stands).
      confirmedAt = body.time ?? row.confirmedAt;
      if (!confirmedAt) throw timeRequired();
    }
    if (action === "confirm" || action === "reschedule") {
      await assertTimeFree(tx, {
        workspaceId: actor.workspaceId,
        agentId: row.agentId,
        appointmentId: row.id,
        at: confirmedAt!,
        override: body.override === true,
      });
    }

    await tx
      .update(appointmentRequest)
      .set({
        status: rule.to,
        confirmedAt,
        staffUserId: actor.userId,
        ...(body.note ? { notes: body.note } : {}),
      })
      .where(
        and(
          eq(appointmentRequest.id, appointmentId),
          eq(appointmentRequest.workspaceId, actor.workspaceId),
        ),
      );

    const when =
      action === "confirm" || action === "reschedule"
        ? ` for ${confirmedAt!.toISOString()}`
        : "";
    await tx.insert(message).values({
      conversationId: row.conversationId,
      senderType: "system",
      senderRef: actor.userId,
      content: `${SYSTEM_MESSAGES[action]}${when}.`,
      metadata: { appointmentRequestId: row.id, action },
      createdAt: sql`clock_timestamp()`,
    });

    // Before the audit event: like every inbox writer, take the conversation
    // row (the notice bumps it) before the workspace audit lock.
    // Completing tells nobody, and an older notice not pushed yet is moot.
    if (action === "complete") {
      await supersedeTelegramNotices(tx, {
        conversationId: row.conversationId,
        appointmentRequestId: row.id,
      });
    }
    const customerNotice =
      action === "complete"
        ? null
        : await notifyCustomerOfAppointment(tx, {
            workspaceId: actor.workspaceId,
            staffUserId: actor.userId,
            appointment: row,
            action,
            status: rule.to,
            at: confirmedAt,
            requestLocale: options.requestLocale,
          });

    await recordAuditEvent(
      {
        workspaceId: actor.workspaceId,
        actorType: "user",
        actorId: actor.userId,
        action: `appointment.${action}`,
        resourceType: "appointment_request",
        resourceId: row.id,
        ipAddress: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
        diff: {
          from: row.status,
          to: rule.to,
          ...(body.override ? { override: true } : {}),
        },
      },
      tx,
    );

    return customerNotice;
  });
  return {
    appointment: await getAppointment(actor.workspaceId, appointmentId),
    customerNotice: await settleNotice(notice),
  };
}

/** Runs a notice's post-commit step (email) and returns the outcome. */
async function settleNotice(
  notice: CustomerNoticeResult | null,
): Promise<AppointmentNoticeOutcome | null> {
  if (!notice) return null;
  return notice.afterCommit ? notice.afterCommit() : notice.outcome;
}

/**
 * Guard against accidental duplicates (not a calendar: services can run in
 * parallel, so staff may override): another request of the same agent that
 * already holds this exact time is a 409. The advisory lock serialises two
 * concurrent confirms of different requests for the same slot.
 */
async function assertTimeFree(
  tx: AuditTx,
  input: {
    workspaceId: string;
    agentId: string;
    appointmentId: string;
    at: Date;
    /** Skip the check, but still take the slot lock (serialises with it). */
    override: boolean;
  },
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`appointment-slot:${input.workspaceId}:${input.agentId}:${input.at.toISOString()}`}, 0))`,
  );
  const [taken] = await tx
    .select({ id: appointmentRequest.id })
    .from(appointmentRequest)
    .where(
      and(
        eq(appointmentRequest.workspaceId, input.workspaceId),
        eq(appointmentRequest.agentId, input.agentId),
        eq(appointmentRequest.confirmedAt, input.at),
        inArray(appointmentRequest.status, [
          ...SLOT_HOLDING_APPOINTMENT_STATUSES,
        ]),
        ne(appointmentRequest.id, input.appointmentId),
      ),
    )
    .limit(1);
  if (taken && !input.override) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "appointment.time_taken",
      message:
        "Another appointment of this agent is already confirmed at this time",
    });
  }
}

function timeRequired(): HttpException {
  return new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
    code: "appointment.time_required",
    message: "A time is required for this action",
  });
}
