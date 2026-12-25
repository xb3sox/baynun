/**
 * Missions (issue #533): staff define a goal, an audience (a contact
 * segment), a channel (a WhatsApp number and its approved template; or,
 * issue #648, a Telegram bot or a Facebook Page for Messenger or Instagram
 * and the owner's opening message), the
 * follow-ups per contact, the wait between them, quiet hours and an
 * approval rule; the worker (`worker.ts`) follows up with each contact until
 * the goal is reached, the contact declines or opts out, or the limit is
 * hit. This file holds the staff actions, the read model and the reply
 * hook; every query is scoped to the caller's workspace.
 */
import * as z from "zod";

import { and, desc, eq, inArray, sql } from "@workspace/db";
import {
  channelConnection,
  contact,
  contactSegment,
  conversation,
  conversationAnalysis,
  dbClockUtc,
  message,
  metaChannel,
  mission,
  missionApprovalEnum,
  missionChannelEnum,
  missionContact,
  telegramChannel,
  whatsappSendJob,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import { withdrawQueuedWhatsAppSends } from "../whatsapp/outbox";
import { findTemplate, templateParameterSchema } from "../whatsapp/templates";
import { MAX_DRAFT_CHARS } from "./ai";
import { isMissionsEnabled } from "./enabled";
import { isValidTimeZone } from "./quiet-hours";

import type { AuditTx } from "../audit/service";
import type { SQL } from "@workspace/db";

type MissionRow = typeof mission.$inferSelect;
export type MissionChannel = MissionRow["channel"];

/** Instagram's text limit; Messenger and Telegram allow more. */
export const MAX_OPENING_CHARS = 1_000;

/** The bot, Page or number a mission follows up on. */
export function missionTargetId(row: MissionRow): string {
  return row.connectionId ?? row.telegramChannelId ?? row.metaChannelId ?? "";
}

/** `mission` rows following up on this channel's bot, Page or number. */
export function sameMissionTarget(channel: MissionChannel, targetId: string) {
  return and(
    eq(mission.channel, channel),
    sql`coalesce(${mission.connectionId}, ${mission.telegramChannelId}, ${mission.metaChannelId}) = ${targetId}`,
  );
}

/** A reply is judged this long after it arrives (the AI answers first). */
export const REPLY_SETTLE_MS = 2 * 60_000;
/**
 * A reply that came after its mission ended is read before another mission
 * writes to the person (#1120). Older ones are not, or the first missions
 * after the release would pay a model call for every past contact.
 */
export const LATE_REPLIES_SINCE = new Date("2026-12-25T00:00:00Z");
const LIST_LIMIT = 100;
const CONTACTS_LIMIT = 200;

export interface StaffActor {
  workspaceId: string;
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const hour = z.number().int().min(0).max(23);

export const createMissionSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    /** What counts as done, in the owner's words. */
    goal: z.string().trim().min(3).max(500),
    channel: z.enum(missionChannelEnum.enumValues).default("whatsapp"),
    /** WhatsApp: the number and its approved template. */
    connectionId: z.string().trim().min(1).max(128).optional(),
    templateId: z.string().trim().min(1).max(128).optional(),
    /** Telegram: the bot; Messenger and Instagram: the Page. */
    channelId: z.string().trim().min(1).max(128).optional(),
    /** The opening message where there are no templates. */
    message: z.string().trim().min(1).max(MAX_OPENING_CHARS).optional(),
    segmentId: z.string().trim().min(1).max(128),
    parameters: z.array(templateParameterSchema).max(50).default([]),
    /** Messages per contact, the opening one included. */
    maxAttempts: z.number().int().min(1).max(10).default(3),
    /** Quiet time on the thread before the next follow-up. */
    followUpAfterHours: z.number().int().min(1).max(720).default(48),
    approval: z.enum(missionApprovalEnum.enumValues).default("ai_drafts"),
    quietHours: z
      .object({ start: hour, end: hour })
      .default({ start: 21, end: 9 }),
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine(isValidTimeZone, "Unknown time zone")
      .default("Asia/Riyadh"),
  })
  .superRefine((input, ctx) => {
    const required =
      input.channel === "whatsapp"
        ? (["connectionId", "templateId"] as const)
        : (["channelId", "message"] as const);
    for (const field of required) {
      if (input[field] === undefined) {
        ctx.addIssue({ code: "custom", path: [field], message: "Required" });
      }
    }
  });

export type CreateMissionInput = z.infer<typeof createMissionSchema>;

export const approveDraftSchema = z.object({
  /** Replaces a text draft before it goes out (templates are fixed). */
  text: z.string().trim().min(1).max(MAX_DRAFT_CHARS).optional(),
});

export const listMissionContactsQuerySchema = z.object({
  status: z.enum(missionContact.status.enumValues).optional(),
});

// ---------------------------------------------------------------------------
// Errors and audit
// ---------------------------------------------------------------------------

function notFound(what: string): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: `${what} not found`,
  });
}

function conflict(code: string, message: string): HttpException {
  return new HttpException(HttpStatusCode.CONFLICT, { code, message });
}

/** Ids and counts only: never phone numbers, goals or message text. */
function audit(
  actor: StaffActor,
  action: string,
  resourceId: string,
  diff: Record<string, unknown>,
  tx: AuditTx,
) {
  return recordAuditEvent(
    {
      workspaceId: actor.workspaceId,
      actorType: "user",
      actorId: actor.userId,
      action,
      resourceType: "mission",
      resourceId,
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
      diff,
    },
    tx,
  );
}

// ---------------------------------------------------------------------------
// Read model
// ---------------------------------------------------------------------------

export interface MissionStats {
  contacts: number;
  active: number;
  awaitingApproval: number;
  goalReached: number;
  declined: number;
  optedOut: number;
  limitReached: number;
  stopped: number;
  skipped: number;
  messagesSent: number;
}

const EMPTY_STATS: MissionStats = {
  contacts: 0,
  active: 0,
  awaitingApproval: 0,
  goalReached: 0,
  declined: 0,
  optedOut: 0,
  limitReached: 0,
  stopped: 0,
  skipped: 0,
  messagesSent: 0,
};

const mc = missionContact;

const countWhere = (condition: SQL) =>
  sql<number>`count(*) filter (where ${condition})`.mapWith(Number);

async function statsFor(
  workspaceId: string,
  missionIds: string[],
): Promise<Map<string, MissionStats>> {
  if (missionIds.length === 0) return new Map();
  const status = (value: string) => countWhere(sql`${mc.status} = ${value}`);
  const rows = await db
    .select({
      missionId: mc.missionId,
      contacts: sql<number>`count(*)`.mapWith(Number),
      active: status("active"),
      awaitingApproval: status("awaiting_approval"),
      goalReached: status("goal_reached"),
      declined: status("declined"),
      optedOut: status("opted_out"),
      limitReached: status("limit_reached"),
      stopped: status("stopped"),
      skipped: status("skipped"),
      messagesSent: sql<number>`coalesce(sum(${mc.attempts}), 0)`.mapWith(
        Number,
      ),
    })
    .from(mc)
    .where(
      and(eq(mc.workspaceId, workspaceId), inArray(mc.missionId, missionIds)),
    )
    .groupBy(mc.missionId);
  return new Map(rows.map(({ missionId, ...stats }) => [missionId, stats]));
}

function serializeMission(
  row: MissionRow,
  segmentName: string | null,
  stats: MissionStats,
) {
  return {
    id: row.id,
    name: row.name,
    goal: row.goal,
    channel: row.channel,
    /** The number, bot or Page. */
    channelId: missionTargetId(row),
    connectionId: row.connectionId,
    templateId: row.templateId,
    templateName: row.templateName,
    templateLanguage: row.templateLanguage,
    parameters: row.parameters,
    message: row.openingText,
    segmentId: row.segmentId,
    segmentName,
    maxAttempts: row.maxAttempts,
    followUpAfterHours: row.followUpAfterHours,
    approval: row.approval,
    quietHours: { start: row.quietStart, end: row.quietEnd },
    timezone: row.timezone,
    status: row.status,
    statusReason: row.statusReason,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    stats,
  };
}

export type SerializedMission = ReturnType<typeof serializeMission>;

function missionsQuery(workspaceId: string) {
  return db
    .select({ mission, segmentName: contactSegment.name })
    .from(mission)
    .leftJoin(
      contactSegment,
      and(
        eq(contactSegment.id, mission.segmentId),
        eq(contactSegment.workspaceId, workspaceId),
      ),
    );
}

export async function listMissions(
  workspaceId: string,
): Promise<SerializedMission[]> {
  const rows = await missionsQuery(workspaceId)
    .where(eq(mission.workspaceId, workspaceId))
    .orderBy(desc(mission.createdAt), desc(mission.id))
    .limit(LIST_LIMIT);
  const stats = await statsFor(
    workspaceId,
    rows.map((row) => row.mission.id),
  );
  return rows.map((row) =>
    serializeMission(
      row.mission,
      row.segmentName,
      stats.get(row.mission.id) ?? EMPTY_STATS,
    ),
  );
}

export async function getMission(
  workspaceId: string,
  missionId: string,
): Promise<SerializedMission> {
  const [row] = await missionsQuery(workspaceId)
    .where(and(eq(mission.id, missionId), eq(mission.workspaceId, workspaceId)))
    .limit(1);
  if (!row) throw notFound("Mission");
  const stats = await statsFor(workspaceId, [missionId]);
  return serializeMission(
    row.mission,
    row.segmentName,
    stats.get(missionId) ?? EMPTY_STATS,
  );
}

/**
 * The mission's contacts with their outcome (status), drafts waiting for
 * approval, and the conversation outcome of their thread (issue #632).
 */
export async function listMissionContacts(
  workspaceId: string,
  missionId: string,
  filter: { status?: (typeof mc.status.enumValues)[number] } = {},
) {
  await getMissionRow(workspaceId, missionId);
  const rows = await db
    .select({
      id: mc.id,
      contactId: mc.contactId,
      contactName: contact.name,
      status: mc.status,
      statusReason: mc.statusReason,
      attempts: mc.attempts,
      nextActionAt: mc.nextActionAt,
      draftKind: mc.draftKind,
      draftText: mc.draftText,
      draftApproved: mc.draftApproved,
      conversationId: mc.conversationId,
      conversationOutcome: conversationAnalysis.outcome,
      lastSentAt: mc.lastSentAt,
      completedAt: mc.completedAt,
    })
    .from(mc)
    .innerJoin(
      contact,
      and(eq(contact.id, mc.contactId), eq(contact.workspaceId, workspaceId)),
    )
    .leftJoin(
      conversationAnalysis,
      and(
        eq(conversationAnalysis.conversationId, mc.conversationId),
        eq(conversationAnalysis.workspaceId, workspaceId),
      ),
    )
    .where(
      and(
        eq(mc.workspaceId, workspaceId),
        eq(mc.missionId, missionId),
        filter.status ? eq(mc.status, filter.status) : undefined,
      ),
    )
    .orderBy(desc(mc.updatedAt), desc(mc.id))
    .limit(CONTACTS_LIMIT);
  return rows;
}

async function getMissionRow(
  workspaceId: string,
  missionId: string,
  executor: AuditTx | typeof db = db,
) {
  const [row] = await executor
    .select()
    .from(mission)
    .where(and(eq(mission.id, missionId), eq(mission.workspaceId, workspaceId)))
    .limit(1);
  if (!row) throw notFound("Mission");
  return row;
}

// ---------------------------------------------------------------------------
// Staff actions
// ---------------------------------------------------------------------------

/**
 * Starts a mission. The number (or bot, or Page), template and segment must
 * be this workspace's (404 otherwise); the template approved, of that
 * number, with exactly its number of values. The worker resolves the
 * segment next pass.
 */
export async function createMission(
  actor: StaffActor,
  input: CreateMissionInput,
): Promise<SerializedMission> {
  if (!isMissionsEnabled()) {
    throw conflict(
      "mission.ai_unavailable",
      "Missions need a configured AI model",
    );
  }
  const created = await db.transaction(async (tx) => {
    const target =
      input.channel === "whatsapp"
        ? await whatsAppTarget(tx, actor.workspaceId, input)
        : await channelTarget(tx, actor.workspaceId, input);
    const [segment] = await tx
      .select({ id: contactSegment.id, name: contactSegment.name })
      .from(contactSegment)
      .where(
        and(
          eq(contactSegment.id, input.segmentId),
          eq(contactSegment.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1);
    if (!segment) throw notFound("Segment");

    const [row] = await tx
      .insert(mission)
      .values({
        workspaceId: actor.workspaceId,
        name: input.name,
        goal: input.goal,
        channel: input.channel,
        ...target,
        segmentId: segment.id,
        maxAttempts: input.maxAttempts,
        followUpAfterHours: input.followUpAfterHours,
        approval: input.approval,
        quietStart: input.quietHours.start,
        quietEnd: input.quietHours.end,
        timezone: input.timezone,
        createdBy: actor.userId,
      })
      .returning();
    if (!row) throw new Error("Failed to create mission");
    await audit(
      actor,
      "mission.created",
      row.id,
      {
        channel: row.channel,
        connectionId: row.connectionId,
        telegramChannelId: row.telegramChannelId,
        metaChannelId: row.metaChannelId,
        templateId: row.templateId,
        segmentId: segment.id,
        maxAttempts: input.maxAttempts,
        followUpAfterHours: input.followUpAfterHours,
        approval: input.approval,
      },
      tx,
    );
    return { row, segmentName: segment.name };
  });
  return serializeMission(created.row, created.segmentName, EMPTY_STATS);
}

/** The workspace's live number and its approved template, with values. */
async function whatsAppTarget(
  tx: AuditTx,
  workspaceId: string,
  input: CreateMissionInput,
) {
  const [conn] = await tx
    .select({ id: channelConnection.id, status: channelConnection.status })
    .from(channelConnection)
    .where(
      and(
        eq(channelConnection.id, input.connectionId ?? ""),
        eq(channelConnection.workspaceId, workspaceId),
        eq(channelConnection.type, "whatsapp"),
      ),
    )
    .limit(1);
  if (!conn) throw notFound("WhatsApp connection");
  if (conn.status === "disabled") {
    throw conflict(
      "whatsapp.connection_disabled",
      "The WhatsApp connection is disabled",
    );
  }
  const template = await findTemplate(
    tx,
    workspaceId,
    conn.id,
    input.templateId ?? "",
  );
  if (template.status !== "approved") {
    throw conflict(
      "whatsapp.template_not_approved",
      "Only approved templates can be sent",
    );
  }
  if (input.parameters.length !== template.variableCount) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "whatsapp.template_parameters",
      message: `This template needs ${template.variableCount} values`,
    });
  }
  return {
    connectionId: conn.id,
    templateId: template.id,
    templateName: template.name,
    templateLanguage: template.languageCode,
    parameters: input.parameters,
  };
}

/**
 * The workspace's live Telegram bot, or Page (with an Instagram account for
 * Instagram), and the owner's opening message.
 */
async function channelTarget(
  tx: AuditTx,
  workspaceId: string,
  input: CreateMissionInput,
) {
  const channelId = input.channelId ?? "";
  const openingText = input.message ?? "";
  if (input.channel === "telegram") {
    const [bot] = await tx
      .select({ id: telegramChannel.id, status: telegramChannel.status })
      .from(telegramChannel)
      .where(
        and(
          eq(telegramChannel.id, channelId),
          eq(telegramChannel.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    if (!bot) throw notFound("Telegram bot");
    if (bot.status === "disabled") {
      throw conflict("mission.channel_disabled", "The bot is disabled");
    }
    return { telegramChannelId: bot.id, openingText };
  }
  const [page] = await tx
    .select({
      id: metaChannel.id,
      status: metaChannel.status,
      instagramAccountId: metaChannel.instagramAccountId,
    })
    .from(metaChannel)
    .where(
      and(
        eq(metaChannel.id, channelId),
        eq(metaChannel.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!page || (input.channel === "instagram" && !page.instagramAccountId)) {
    throw notFound(
      input.channel === "instagram" ? "Instagram account" : "Facebook Page",
    );
  }
  if (page.status === "disabled") {
    throw conflict("mission.channel_disabled", "The Page is disabled");
  }
  return { metaChannelId: page.id, openingText };
}

/** Stops a running mission: no contact is messaged again. */
export async function cancelMission(
  actor: StaffActor,
  missionId: string,
): Promise<SerializedMission> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: mission.id, status: mission.status })
      .from(mission)
      .where(
        and(
          eq(mission.id, missionId),
          eq(mission.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1)
      .for("update");
    if (!row) throw notFound("Mission");
    if (row.status !== "running") {
      throw conflict(
        "mission.not_cancellable",
        "Only a running mission can be cancelled",
      );
    }
    await tx
      .update(mission)
      .set({
        status: "cancelled",
        statusReason: null,
        completedAt: dbClockUtc(),
      })
      .where(eq(mission.id, row.id));
    await stopOpenContacts(
      tx,
      { workspaceId: actor.workspaceId, missionId: row.id },
      "mission_cancelled",
    );
    await audit(actor, "mission.cancelled", row.id, {}, tx);
  });
  return getMission(actor.workspaceId, missionId);
}

/**
 * Withdraws the mission's sends still waiting in the outbox (of one contact,
 * or all), so a stop takes effect before the bulk lane reaches them. On
 * Telegram, Messenger and Instagram the waiting reply is failed before any
 * push claims it (a claimed one is re-checked by the push itself).
 */
export async function recallMissionSends(
  tx: AuditTx,
  input: { workspaceId: string; missionId: string; contactId?: string },
): Promise<number> {
  const threads = tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, input.workspaceId),
        inArray(conversation.channel, ["telegram", "messenger", "instagram"]),
        input.contactId
          ? eq(conversation.contactId, input.contactId)
          : undefined,
      ),
    );
  const error = {
    code: "mission_stopped",
    message: "The mission stopped before this message was sent",
    providerCode: null,
    source: "system",
    at: new Date().toISOString(),
  };
  const pushed = await tx
    .update(message)
    .set({
      deliveryStatus: "failed",
      metadata: sql`coalesce(${message.metadata}, '{}'::jsonb) || jsonb_build_object('deliveryError', ${JSON.stringify(error)}::jsonb)`,
    })
    .where(
      and(
        inArray(message.conversationId, threads),
        eq(message.deliveryStatus, "pending"),
        sql`${message.metadata} ->> 'missionId' = ${input.missionId}`,
        sql`(${message.metadata} -> 'telegram' ->> 'sendingAt') is null`,
        sql`(${message.metadata} -> 'meta' ->> 'sendingAt') is null`,
      ),
    )
    .returning({ id: message.id });
  const queued = await tx
    .select({ id: message.id })
    .from(whatsappSendJob)
    .innerJoin(message, eq(message.id, whatsappSendJob.messageId))
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(whatsappSendJob.workspaceId, input.workspaceId),
        eq(whatsappSendJob.status, "queued"),
        eq(conversation.workspaceId, input.workspaceId),
        sql`${message.metadata} ->> 'missionId' = ${input.missionId}`,
        input.contactId
          ? eq(conversation.contactId, input.contactId)
          : undefined,
      ),
    );
  const withdrawn = await withdrawQueuedWhatsAppSends(tx, {
    workspaceId: input.workspaceId,
    messageIds: queued.map((row) => row.id),
    code: "mission_stopped",
    message: "The mission stopped before this message was sent",
  });
  return withdrawn + pushed.length;
}

/** Ends every contact still followed up (cancel, or the mission failed). */
export async function stopOpenContacts(
  tx: AuditTx,
  target: { workspaceId: string; missionId: string },
  reason: string,
) {
  const { missionId } = target;
  await recallMissionSends(tx, target);
  await tx
    .update(mc)
    .set({
      status: "stopped",
      statusReason: reason,
      draftKind: null,
      draftText: null,
      draftApproved: false,
      completedAt: dbClockUtc(),
    })
    .where(
      and(
        eq(mc.missionId, missionId),
        inArray(mc.status, ["active", "awaiting_approval"]),
      ),
    );
}

async function lockDraft(
  tx: AuditTx,
  actor: StaffActor,
  missionId: string,
  rowId: string,
) {
  const parent = await getMissionRow(actor.workspaceId, missionId, tx);
  const [row] = await tx
    .select()
    .from(mc)
    .where(
      and(
        eq(mc.id, rowId),
        eq(mc.missionId, parent.id),
        eq(mc.workspaceId, actor.workspaceId),
      ),
    )
    .limit(1)
    .for("update");
  if (!row) throw notFound("Mission contact");
  if (row.status !== "awaiting_approval" || parent.status !== "running") {
    throw conflict(
      "mission.no_pending_draft",
      "This contact has no message waiting for approval",
    );
  }
  return row;
}

/**
 * Approves the contact's pending draft (a text draft may be edited first).
 * The worker sends it on its next pass, re-checking opt-out, quiet hours and
 * the 24h window; a reply that arrives first drops the draft.
 */
export async function approveMissionDraft(
  actor: StaffActor,
  missionId: string,
  rowId: string,
  input: z.infer<typeof approveDraftSchema>,
) {
  await db.transaction(async (tx) => {
    const row = await lockDraft(tx, actor, missionId, rowId);
    const edited = input.text !== undefined && row.draftKind === "text";
    await tx
      .update(mc)
      .set({
        status: "active",
        draftApproved: true,
        ...(edited ? { draftText: input.text } : {}),
        nextActionAt: dbClockUtc(),
      })
      .where(eq(mc.id, row.id));
    await audit(
      actor,
      "mission.draft_approved",
      missionId,
      { missionContactId: row.id, kind: row.draftKind, edited },
      tx,
    );
  });
  return { success: true };
}

/** Rejects the pending draft: this contact is not followed up again. */
export async function rejectMissionDraft(
  actor: StaffActor,
  missionId: string,
  rowId: string,
) {
  await db.transaction(async (tx) => {
    const row = await lockDraft(tx, actor, missionId, rowId);
    await tx
      .update(mc)
      .set({
        status: "stopped",
        statusReason: "draft_rejected",
        draftKind: null,
        draftText: null,
        draftApproved: false,
        completedAt: dbClockUtc(),
      })
      .where(eq(mc.id, row.id));
    await audit(
      actor,
      "mission.draft_rejected",
      missionId,
      { missionContactId: row.id },
      tx,
    );
  });
  return { success: true };
}

// ---------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------

/**
 * A customer message on a mission's number, bot or Page: the contact's open
 * mission rows become due shortly (the worker judges the reply), and a
 * pending draft is dropped (it no longer fits the thread). Called for every
 * stored inbound WhatsApp, Telegram, Messenger and Instagram message; never
 * throws, so it cannot fail an ingest.
 */
export async function recordMissionReply(input: {
  workspaceId: string;
  channel: MissionChannel;
  /** The number, bot or Page the message arrived on. */
  targetId: string;
  contactId: string;
}): Promise<number> {
  try {
    const running = db
      .select({ id: mission.id })
      .from(mission)
      .where(
        and(
          eq(mission.workspaceId, input.workspaceId),
          sameMissionTarget(input.channel, input.targetId),
          eq(mission.status, "running"),
        ),
      );
    const updated = await db
      .update(mc)
      .set({
        status: "active",
        draftKind: null,
        draftText: null,
        draftApproved: false,
        nextActionAt: sql`${dbClockUtc()} + make_interval(secs => ${REPLY_SETTLE_MS / 1000})`,
      })
      .where(
        and(
          eq(mc.workspaceId, input.workspaceId),
          eq(mc.contactId, input.contactId),
          inArray(mc.status, ["active", "awaiting_approval"]),
          inArray(mc.missionId, running),
        ),
      )
      .returning({ id: mc.id });
    return updated.length;
  } catch (error) {
    logger.warn(
      {
        errorName: error instanceof Error ? error.name : "Error",
        channel: input.channel,
        targetId: input.targetId,
      },
      "Mission reply could not be recorded",
    );
    return 0;
  }
}
