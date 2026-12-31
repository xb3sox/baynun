/**
 * WhatsApp template campaigns (issue #531): staff pick an approved template,
 * a contact segment and a send time; the worker sends the template to every
 * contact of the segment through the WhatsApp outbox (`outbox.ts`).
 *
 * Rules:
 * - Templates only (the one message kind Meta allows outside the 24h
 *   window): approved, of the campaign's own number, with its name, language
 *   and values fixed at creation. Each batch re-checks it and stops the
 *   campaign (`template_unavailable`) rather than queue messages the outbox
 *   would refuse one by one.
 * - Opt-out (#143): a contact opted out on the campaign's number is skipped
 *   (`contact_opted_out`) when the campaign starts and again right before its
 *   message is queued; the outbox checks once more before the request.
 * - Meta's messaging limit: at most the number's `messagingLimit` unique
 *   contacts per rolling 24h, counted over all of the workspace's campaigns
 *   (Meta counts per business portfolio, shared by its numbers). At the limit
 *   a campaign waits (`statusReason = messaging_limit`) and resumes as the
 *   window rolls.
 * - Throttled per number: at most `perConnectionPerMinute` recipients queued
 *   per minute and `inFlightPerConnection` campaign messages waiting in the
 *   outbox (what a cancel cannot recall).
 * - Customer replies first: campaign messages go into the outbox's bulk lane
 *   (`sendWhatsAppMessage({ bulk: true })`), which the worker drains only
 *   when no other send is due, so replies in any workspace never wait behind
 *   a campaign.
 *
 * Idempotent and resumable: starting (segment -> recipient rows) and queuing
 * a recipient (message + outbox job + recipient state) each commit in one
 * transaction, under row locks taken with SKIP LOCKED and one dispatch lock
 * per workspace; a crash or a second worker never queues a recipient twice,
 * and the next pass carries on where the last one stopped. The outbox sends
 * each queued message at most once.
 *
 * Results: delivery and read counts are the queued messages' own statuses,
 * kept current by Meta's status webhooks (`applyWhatsAppStatus`). A reply is
 * the contact's next message on that number within `CAMPAIGN_REPLY_WINDOW_MS`
 * (`recordCampaignReply`); it lands in the inbox thread that holds the
 * campaign message, even past the usual 24h thread continuity (new threads
 * start closed and reopen on the reply; see `thread.ts`).
 */
import * as z from "zod";

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
} from "@workspace/db";
import {
  channelConnection,
  contact,
  contactSegment,
  conversation,
  dbClockUtc,
  message,
  whatsappCampaign,
  whatsappCampaignRecipient,
  whatsappOptOut,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import { contactFilterSql } from "../contacts/filters";
import { sendWhatsAppMessage } from "./outbox";
import { lockWhatsAppSends, whatsAppSendAllowance } from "./send-allowance";
import {
  findTemplate,
  renderTemplateBody,
  templateParameterSchema,
} from "./templates";
import { awaitingCampaignReply, findOrCreateWhatsAppThread } from "./thread";

import type { AuditTx } from "../audit/service";
import type { SendWaitReason } from "./send-allowance";
import type { SQL } from "@workspace/db";

type CampaignRow = typeof whatsappCampaign.$inferSelect;
type TemplateRow = typeof whatsappTemplate.$inferSelect;

/** Meta's messaging limit tiers; null on a connection means unlimited. */
export const MESSAGING_LIMITS = [250, 2000, 10_000, 100_000] as const;
export const messagingLimitSchema = z.literal(MESSAGING_LIMITS).nullable();

export { CAMPAIGN_REPLY_WINDOW_MS } from "./thread";
const MAX_SCHEDULE_AHEAD_MS = 90 * 24 * 60 * 60_000;
/** A send time this far in the past (a slow form) still means "now". */
const PAST_TOLERANCE_MS = 5 * 60_000;
const CAMPAIGNS_PER_PASS = 10;
const LIST_LIMIT = 100;

export interface CampaignLimits {
  /** Recipients queued per number per minute (room left for replies). */
  perConnectionPerMinute: number;
  /** Campaign messages a number may have waiting in the outbox. */
  inFlightPerConnection: number;
  /** Recipients one pass queues for one campaign. */
  batch: number;
}

export const DEFAULT_CAMPAIGN_LIMITS: CampaignLimits = {
  perConnectionPerMinute: 300,
  inFlightPerConnection: 100,
  batch: 50,
};

export interface StaffActor {
  workspaceId: string;
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export const createCampaignSchema = z.object({
  name: z.string().trim().min(1).max(120),
  connectionId: z.string().trim().min(1).max(128),
  templateId: z.string().trim().min(1).max(128),
  segmentId: z.string().trim().min(1).max(128),
  /** Values for the template's `{{1}}`, `{{2}}`, ... in order. */
  parameters: z.array(templateParameterSchema).max(50).default([]),
  /** ISO-8601 with an offset; omitted = now. */
  scheduledAt: z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value))
    .optional(),
});

export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;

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

function unprocessable(code: string, message: string): HttpException {
  return new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
    code,
    message,
  });
}

/** Ids and counts only: never phone numbers or template values. */
function audit(
  actor: StaffActor,
  action: string,
  campaignId: string,
  diff: Record<string, unknown>,
  tx: AuditTx,
) {
  return recordAuditEvent(
    {
      workspaceId: actor.workspaceId,
      actorType: "user",
      actorId: actor.userId,
      action,
      resourceType: "whatsapp_campaign",
      resourceId: campaignId,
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

export interface CampaignStats {
  /** Contacts of the segment with a phone, when the campaign started. */
  recipients: number;
  /** Not queued yet. */
  pending: number;
  /** Never sent (opted out, no phone, refused by the outbox). */
  skipped: number;
  optedOut: number;
  /** Handed to the outbox; the next counts are its messages' statuses. */
  queued: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  replied: number;
}

const EMPTY_STATS: CampaignStats = {
  recipients: 0,
  pending: 0,
  skipped: 0,
  optedOut: 0,
  queued: 0,
  sent: 0,
  delivered: 0,
  read: 0,
  failed: 0,
  replied: 0,
};

const r = whatsappCampaignRecipient;

const countWhere = (condition: SQL) =>
  sql<number>`count(*) filter (where ${condition})`.mapWith(Number);

async function statsFor(
  workspaceId: string,
  campaignIds: string[],
): Promise<Map<string, CampaignStats>> {
  if (campaignIds.length === 0) return new Map();
  const rows = await db
    .select({
      campaignId: r.campaignId,
      recipients: sql<number>`count(*)`.mapWith(Number),
      pending: countWhere(sql`${r.status} = 'pending'`),
      skipped: countWhere(sql`${r.status} = 'skipped'`),
      optedOut: countWhere(
        sql`${r.status} = 'skipped' and ${r.skipReason} = 'contact_opted_out'`,
      ),
      queued: countWhere(sql`${r.status} = 'queued'`),
      sent: countWhere(
        sql`${r.status} = 'queued' and ${message.deliveryStatus} in ('sent', 'delivered', 'read')`,
      ),
      delivered: countWhere(
        sql`${r.status} = 'queued' and ${message.deliveryStatus} in ('delivered', 'read')`,
      ),
      read: countWhere(
        sql`${r.status} = 'queued' and ${message.deliveryStatus} = 'read'`,
      ),
      failed: countWhere(
        sql`${r.status} = 'queued' and ${message.deliveryStatus} = 'failed'`,
      ),
      replied: countWhere(sql`${r.repliedAt} is not null`),
    })
    .from(r)
    .leftJoin(message, eq(message.id, r.messageId))
    .where(
      and(eq(r.workspaceId, workspaceId), inArray(r.campaignId, campaignIds)),
    )
    .groupBy(r.campaignId);
  return new Map(
    rows.map(({ campaignId, ...stats }) => [campaignId, stats] as const),
  );
}

function serializeCampaign(
  row: CampaignRow,
  segmentName: string | null,
  stats: CampaignStats,
) {
  return {
    id: row.id,
    name: row.name,
    connectionId: row.connectionId,
    templateId: row.templateId,
    templateName: row.templateName,
    templateLanguage: row.templateLanguage,
    parameters: row.parameters,
    segmentId: row.segmentId,
    segmentName,
    status: row.status,
    statusReason: row.statusReason,
    scheduledAt: row.scheduledAt,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    stats,
  };
}

export type SerializedCampaign = ReturnType<typeof serializeCampaign>;

function campaignsQuery(workspaceId: string) {
  return db
    .select({ campaign: whatsappCampaign, segmentName: contactSegment.name })
    .from(whatsappCampaign)
    .leftJoin(
      contactSegment,
      and(
        eq(contactSegment.id, whatsappCampaign.segmentId),
        eq(contactSegment.workspaceId, workspaceId),
      ),
    );
}

/** The workspace's latest campaigns with their results, newest first. */
export async function listCampaigns(
  workspaceId: string,
): Promise<SerializedCampaign[]> {
  const rows = await campaignsQuery(workspaceId)
    .where(eq(whatsappCampaign.workspaceId, workspaceId))
    .orderBy(desc(whatsappCampaign.createdAt), desc(whatsappCampaign.id))
    .limit(LIST_LIMIT);
  const stats = await statsFor(
    workspaceId,
    rows.map((row) => row.campaign.id),
  );
  return rows.map((row) =>
    serializeCampaign(
      row.campaign,
      row.segmentName,
      stats.get(row.campaign.id) ?? EMPTY_STATS,
    ),
  );
}

export async function getCampaign(
  workspaceId: string,
  campaignId: string,
): Promise<SerializedCampaign> {
  const [row] = await campaignsQuery(workspaceId)
    .where(
      and(
        eq(whatsappCampaign.id, campaignId),
        eq(whatsappCampaign.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!row) throw notFound("Campaign");
  const stats = await statsFor(workspaceId, [campaignId]);
  return serializeCampaign(
    row.campaign,
    row.segmentName,
    stats.get(campaignId) ?? EMPTY_STATS,
  );
}

// ---------------------------------------------------------------------------
// Staff actions
// ---------------------------------------------------------------------------

/**
 * Schedules a campaign. The number, template and segment must be this
 * workspace's (404 otherwise); the template approved, of that number, with
 * exactly its number of values. The send time is now or within 90 days.
 */
export async function createCampaign(
  actor: StaffActor,
  input: CreateCampaignInput,
): Promise<SerializedCampaign> {
  const now = Date.now();
  const scheduledAt = input.scheduledAt ?? new Date(now);
  if (scheduledAt.getTime() < now - PAST_TOLERANCE_MS) {
    throw unprocessable(
      "whatsapp.campaign_time_past",
      "The send time has already passed",
    );
  }
  if (scheduledAt.getTime() > now + MAX_SCHEDULE_AHEAD_MS) {
    throw unprocessable(
      "whatsapp.campaign_time_too_far",
      "Schedule the campaign within 90 days",
    );
  }

  const created = await db.transaction(async (tx) => {
    const [conn] = await tx
      .select({ id: channelConnection.id, status: channelConnection.status })
      .from(channelConnection)
      .where(
        and(
          eq(channelConnection.id, input.connectionId),
          eq(channelConnection.workspaceId, actor.workspaceId),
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
      actor.workspaceId,
      conn.id,
      input.templateId,
    );
    if (template.status !== "approved") {
      throw conflict(
        "whatsapp.template_not_approved",
        "Only approved templates can be sent",
      );
    }
    if (input.parameters.length !== template.variableCount) {
      throw unprocessable(
        "whatsapp.template_parameters",
        `This template needs ${template.variableCount} values`,
      );
    }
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
      .insert(whatsappCampaign)
      .values({
        workspaceId: actor.workspaceId,
        name: input.name,
        connectionId: conn.id,
        templateId: template.id,
        templateName: template.name,
        templateLanguage: template.languageCode,
        parameters: input.parameters,
        segmentId: segment.id,
        scheduledAt,
        createdBy: actor.userId,
      })
      .returning();
    if (!row) throw new Error("Failed to create campaign");
    await audit(
      actor,
      "whatsapp.campaign_created",
      row.id,
      {
        connectionId: conn.id,
        templateId: template.id,
        segmentId: segment.id,
        scheduledAt: scheduledAt.toISOString(),
      },
      tx,
    );
    return { row, segmentName: segment.name };
  });
  return serializeCampaign(created.row, created.segmentName, EMPTY_STATS);
}

/**
 * Stops a scheduled or running campaign: nobody else is queued. Messages
 * already in the outbox (at most `inFlightPerConnection`) still go out.
 */
export async function cancelCampaign(
  actor: StaffActor,
  campaignId: string,
): Promise<SerializedCampaign> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: whatsappCampaign.id, status: whatsappCampaign.status })
      .from(whatsappCampaign)
      .where(
        and(
          eq(whatsappCampaign.id, campaignId),
          eq(whatsappCampaign.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1)
      .for("update");
    if (!row) throw notFound("Campaign");
    if (row.status !== "scheduled" && row.status !== "running") {
      throw conflict(
        "whatsapp.campaign_not_cancellable",
        "Only a scheduled or running campaign can be cancelled",
      );
    }
    await tx
      .update(whatsappCampaign)
      .set({
        status: "cancelled",
        statusReason: null,
        completedAt: dbClockUtc(),
      })
      .where(eq(whatsappCampaign.id, row.id));
    await audit(
      actor,
      "whatsapp.campaign_cancelled",
      row.id,
      { from: row.status },
      tx,
    );
  });
  return getCampaign(actor.workspaceId, campaignId);
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

export interface CampaignPassResult {
  /** Campaigns whose recipients were resolved this pass. */
  started: number;
  queued: number;
  skipped: number;
  completed: number;
  failed: number;
  /** Running campaigns with nothing queued: throttled or at the limit. */
  waiting: number;
}

export type CampaignWaitReason = SendWaitReason;

/**
 * One worker pass: starts the campaigns that are due, then queues one batch
 * for each running campaign. Several workers may run it at once.
 */
export async function runCampaignPass(
  options: { workspaceId?: string; limits?: Partial<CampaignLimits> } = {},
): Promise<CampaignPassResult> {
  const limits = { ...DEFAULT_CAMPAIGN_LIMITS, ...options.limits };
  const result: CampaignPassResult = {
    started: 0,
    queued: 0,
    skipped: 0,
    completed: 0,
    failed: 0,
    waiting: 0,
  };

  for (let i = 0; i < CAMPAIGNS_PER_PASS; i += 1) {
    const outcome = await startNextDueCampaign(options.workspaceId);
    if (!outcome) break;
    result[outcome] += 1;
  }

  // Least recently touched first: every batch touches its campaign, so
  // several running campaigns take turns.
  const running = await db
    .select({ id: whatsappCampaign.id })
    .from(whatsappCampaign)
    .where(
      and(
        eq(whatsappCampaign.status, "running"),
        options.workspaceId
          ? eq(whatsappCampaign.workspaceId, options.workspaceId)
          : undefined,
      ),
    )
    .orderBy(asc(whatsappCampaign.updatedAt), asc(whatsappCampaign.id))
    .limit(CAMPAIGNS_PER_PASS);
  for (const campaign of running) {
    const batch = await dispatchCampaignBatch(campaign.id, limits);
    result.queued += batch.queued;
    result.skipped += batch.skipped;
    result.completed += batch.completed;
    result.failed += batch.failed;
    result.waiting += batch.waiting;
  }
  return result;
}

async function stopCampaign(tx: AuditTx, campaignId: string, reason: string) {
  await tx
    .update(whatsappCampaign)
    .set({
      status: "failed",
      statusReason: reason,
      completedAt: dbClockUtc(),
    })
    .where(eq(whatsappCampaign.id, campaignId));
}

async function findLiveConnection(tx: AuditTx, campaign: CampaignRow) {
  const [conn] = await tx
    .select({
      id: channelConnection.id,
      workspaceId: channelConnection.workspaceId,
      agentId: channelConnection.agentId,
      status: channelConnection.status,
      messagingLimit: channelConnection.messagingLimit,
    })
    .from(channelConnection)
    .where(
      and(
        eq(channelConnection.id, campaign.connectionId),
        eq(channelConnection.workspaceId, campaign.workspaceId),
        eq(channelConnection.type, "whatsapp"),
      ),
    )
    .limit(1);
  return conn && conn.status !== "disabled" ? conn : null;
}

type LiveConnection = NonNullable<
  Awaited<ReturnType<typeof findLiveConnection>>
>;

/**
 * Resolves the segment of the next due campaign into recipient rows (each
 * contact with a phone, once; opted-out ones recorded as skipped) and marks
 * it running, in one transaction.
 */
async function startNextDueCampaign(
  workspaceId: string | undefined,
): Promise<"started" | "failed" | null> {
  return db.transaction(async (tx) => {
    const [campaign] = await tx
      .select()
      .from(whatsappCampaign)
      .where(
        and(
          eq(whatsappCampaign.status, "scheduled"),
          lte(whatsappCampaign.scheduledAt, dbClockUtc()),
          workspaceId
            ? eq(whatsappCampaign.workspaceId, workspaceId)
            : undefined,
        ),
      )
      .orderBy(asc(whatsappCampaign.scheduledAt), asc(whatsappCampaign.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!campaign) return null;

    const conn = await findLiveConnection(tx, campaign);
    if (!conn) {
      await stopCampaign(tx, campaign.id, "connection_disabled");
      return "failed";
    }
    const [segment] = campaign.segmentId
      ? await tx
          .select({ filter: contactSegment.filter })
          .from(contactSegment)
          .where(
            and(
              eq(contactSegment.id, campaign.segmentId),
              eq(contactSegment.workspaceId, campaign.workspaceId),
            ),
          )
          .limit(1)
      : [];
    if (!segment) {
      await stopCampaign(tx, campaign.id, "segment_deleted");
      return "failed";
    }

    const optedOut = sql`exists (select 1 from ${whatsappOptOut} where ${and(
      eq(whatsappOptOut.workspaceId, campaign.workspaceId),
      eq(whatsappOptOut.connectionId, conn.id),
      eq(whatsappOptOut.contactId, contact.id),
      eq(whatsappOptOut.optedOut, true),
    )})`;
    const members = and(
      eq(contact.workspaceId, campaign.workspaceId),
      isNotNull(contact.phone),
      contactFilterSql(campaign.workspaceId, segment.filter),
    );
    // Contacts first, in id order, as a merge locks them (#1123). The insert
    // then reads the segment again: a merge this waited for may have moved a
    // phone to a contact that was not in it.
    await tx
      .select({ id: contact.id })
      .from(contact)
      .where(members)
      .orderBy(asc(contact.id))
      .for("key share");
    const inserted = await tx.execute<{ status: string }>(sql`
      insert into ${r} (id, workspace_id, campaign_id, contact_id, status, skip_reason)
      select replace(gen_random_uuid()::text, '-', ''), ${campaign.workspaceId}, ${campaign.id}, ${contact.id},
        case when ${optedOut} then 'skipped'::whatsapp_campaign_recipient_status
          else 'pending'::whatsapp_campaign_recipient_status end,
        case when ${optedOut} then 'contact_opted_out' end
      from ${contact}
      where ${members}
      on conflict (campaign_id, contact_id) do nothing
      returning status
    `);

    await tx
      .update(whatsappCampaign)
      .set({
        status: "running",
        statusReason: null,
        startedAt: dbClockUtc(),
        recipientCount: inserted.length,
      })
      .where(eq(whatsappCampaign.id, campaign.id));
    await recordAuditEvent(
      {
        workspaceId: campaign.workspaceId,
        actorType: "system",
        action: "whatsapp.campaign_started",
        resourceType: "whatsapp_campaign",
        resourceId: campaign.id,
        diff: {
          recipients: inserted.length,
          optedOut: inserted.filter((row) => row.status === "skipped").length,
        },
      },
      tx,
    );
    return "started";
  });
}

interface BatchResult {
  queued: number;
  skipped: number;
  completed: number;
  failed: number;
  waiting: number;
}

/** Queues up to one batch of a running campaign's pending recipients. */
async function dispatchCampaignBatch(
  campaignId: string,
  limits: CampaignLimits,
): Promise<BatchResult> {
  const result: BatchResult = {
    queued: 0,
    skipped: 0,
    completed: 0,
    failed: 0,
    waiting: 0,
  };
  return db.transaction(async (tx) => {
    const [campaign] = await tx
      .select()
      .from(whatsappCampaign)
      .where(
        and(
          eq(whatsappCampaign.id, campaignId),
          eq(whatsappCampaign.status, "running"),
        ),
      )
      .limit(1)
      .for("update", { skipLocked: true });
    if (!campaign) return result;
    // One dispatcher per workspace at a time: the throttle and the
    // messaging limit below are counted exactly, across workers.
    const locked = await lockWhatsAppSends(tx, campaign.workspaceId, {
      wait: false,
    });
    if (!locked) return result;

    const conn = await findLiveConnection(tx, campaign);
    if (!conn) {
      await stopCampaign(tx, campaign.id, "connection_disabled");
      return { ...result, failed: 1 };
    }
    // Still the approved template the campaign was created with.
    const [template] = campaign.templateId
      ? await tx
          .select()
          .from(whatsappTemplate)
          .where(
            and(
              eq(whatsappTemplate.id, campaign.templateId),
              eq(whatsappTemplate.workspaceId, campaign.workspaceId),
              eq(whatsappTemplate.connectionId, conn.id),
            ),
          )
          .limit(1)
      : [];
    if (
      !template ||
      template.status !== "approved" ||
      template.name !== campaign.templateName ||
      template.languageCode !== campaign.templateLanguage ||
      template.variableCount !== campaign.parameters.length
    ) {
      await stopCampaign(tx, campaign.id, "template_unavailable");
      return { ...result, failed: 1 };
    }

    const allowance = await whatsAppSendAllowance(
      tx,
      {
        workspaceId: campaign.workspaceId,
        connectionId: conn.id,
        messagingLimit: conn.messagingLimit,
      },
      limits,
    );
    const recipients =
      allowance.count > 0
        ? await lockRecipients(
            tx,
            campaign,
            Math.min(allowance.count, limits.batch),
          )
        : [];
    for (const recipient of recipients) {
      const outcome = await queueRecipient(
        tx,
        campaign,
        conn,
        template,
        recipient,
      );
      result[outcome] += 1;
    }

    const [left] = await tx
      .select({ id: r.id })
      .from(r)
      .where(and(eq(r.campaignId, campaign.id), eq(r.status, "pending")))
      .limit(1);
    if (!left) {
      await tx
        .update(whatsappCampaign)
        .set({
          status: "completed",
          statusReason: null,
          completedAt: dbClockUtc(),
        })
        .where(eq(whatsappCampaign.id, campaign.id));
      return { ...result, completed: 1 };
    }
    if (recipients.length === 0) result.waiting = 1;
    // At the limit once this batch used all the room it had. Also touches
    // `updated_at`, so running campaigns take turns.
    const atLimit =
      allowance.limitedBy === "messaging_limit" &&
      result.queued >= allowance.count;
    await tx
      .update(whatsappCampaign)
      .set({ statusReason: atLimit ? "messaging_limit" : null })
      .where(eq(whatsappCampaign.id, campaign.id));
    return result;
  });
}

/**
 * Locks the next pending recipients, their contacts first: a merge and an
 * erase lock the contact, then its place in the campaign (#1123). A contact
 * they hold is not waited for: it stays pending for a later pass, under the
 * contact it was merged into.
 */
async function lockRecipients(
  tx: AuditTx,
  campaign: CampaignRow,
  limit: number,
) {
  const pending = and(eq(r.campaignId, campaign.id), eq(r.status, "pending"));
  const next = await tx
    .select({ id: r.id, contactId: r.contactId })
    .from(r)
    .where(pending)
    .orderBy(asc(r.id))
    .limit(limit);
  const locked = await tx
    .select({ id: contact.id })
    .from(contact)
    .where(
      and(
        eq(contact.workspaceId, campaign.workspaceId),
        inArray(
          contact.id,
          next.map((row) => row.contactId),
        ),
      ),
    )
    .orderBy(asc(contact.id))
    .for("key share", { skipLocked: true });
  // Read again: a merge may have ended between the two.
  return tx
    .select({ id: r.id, contactId: r.contactId })
    .from(r)
    .where(
      and(
        pending,
        inArray(
          r.id,
          next.map((row) => row.id),
        ),
        inArray(
          r.contactId,
          locked.map((row) => row.id),
        ),
      ),
    )
    .orderBy(asc(r.id))
    .for("update");
}

/**
 * Queues one recipient: re-checks phone and opt-out, writes the template
 * message into the contact's thread and its outbox job, and records the
 * outcome, inside a savepoint so one bad row never blocks the batch.
 */
async function queueRecipient(
  tx: AuditTx,
  campaign: CampaignRow,
  conn: LiveConnection,
  template: TemplateRow,
  recipient: { id: string; contactId: string },
): Promise<"queued" | "skipped"> {
  const skip = async (
    executor: AuditTx,
    reason: string,
    messageId: string | null = null,
  ) => {
    await executor
      .update(r)
      .set({ status: "skipped", skipReason: reason, messageId })
      .where(eq(r.id, recipient.id));
    return "skipped" as const;
  };
  try {
    return await tx.transaction(async (sp) => {
      const [person] = await sp
        .select({ phone: contact.phone })
        .from(contact)
        .where(
          and(
            eq(contact.id, recipient.contactId),
            eq(contact.workspaceId, campaign.workspaceId),
          ),
        )
        .limit(1);
      if (!person?.phone) return skip(sp, "no_phone");
      const [optOut] = await sp
        .select({ id: whatsappOptOut.id })
        .from(whatsappOptOut)
        .where(
          and(
            eq(whatsappOptOut.workspaceId, campaign.workspaceId),
            eq(whatsappOptOut.connectionId, conn.id),
            eq(whatsappOptOut.contactId, recipient.contactId),
            eq(whatsappOptOut.optedOut, true),
          ),
        )
        .limit(1);
      if (optOut) return skip(sp, "contact_opted_out");

      // A new thread starts closed: it reaches the inbox when the customer
      // answers (and reopens it).
      const thread = await findOrCreateWhatsAppThread(
        sp,
        conn,
        recipient.contactId,
        { newStatus: "closed" },
      );
      const [saved] = await sp
        .insert(message)
        .values({
          conversationId: thread.id,
          senderType: "human",
          senderRef: campaign.createdBy,
          content: renderTemplateBody(template.bodyText, campaign.parameters),
          deliveryStatus: "pending",
          metadata: {
            whatsappTemplate: {
              templateId: template.id,
              name: template.name,
              languageCode: template.languageCode,
              category: template.category,
              parameters: campaign.parameters,
            },
            campaignId: campaign.id,
          },
          createdAt: sql`clock_timestamp()`,
        })
        .returning({ id: message.id });
      if (!saved) throw new Error("Failed to store the campaign message");
      await sp
        .update(conversation)
        .set({ lastMessageAt: sql`clock_timestamp()` })
        .where(
          and(
            eq(conversation.id, thread.id),
            eq(conversation.workspaceId, campaign.workspaceId),
          ),
        );
      const queued = await sendWhatsAppMessage(sp, {
        workspaceId: campaign.workspaceId,
        messageId: saved.id,
        bulk: true,
      });
      // Refused by the outbox's own rules: stored failed, with its reason.
      if (!queued.queued) return skip(sp, queued.code, saved.id);
      await sp
        .update(r)
        .set({ status: "queued", messageId: saved.id, queuedAt: dbClockUtc() })
        .where(eq(r.id, recipient.id));
      return "queued" as const;
    });
  } catch (error) {
    logger.error(
      { ...safeErrorInfo(error), campaignId: campaign.id },
      "WhatsApp campaign recipient could not be queued",
    );
    return skip(tx, "queue_error");
  }
}

// ---------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------

/**
 * Stamps a reply on the contact's latest campaign message on this number
 * (sent within the reply window, not already answered). Called for every
 * stored inbound message; never throws, so it cannot fail an ingest.
 */
export async function recordCampaignReply(input: {
  workspaceId: string;
  connectionId: string;
  contactId: string;
}): Promise<boolean> {
  try {
    const latest = db
      .select({ id: r.id })
      .from(r)
      .innerJoin(whatsappCampaign, eq(whatsappCampaign.id, r.campaignId))
      .innerJoin(message, eq(message.id, r.messageId))
      .where(
        and(
          awaitingCampaignReply(input.workspaceId, input.contactId),
          eq(whatsappCampaign.workspaceId, input.workspaceId),
          eq(whatsappCampaign.connectionId, input.connectionId),
        ),
      )
      .orderBy(desc(r.queuedAt))
      .limit(1);
    const stamped = await db
      .update(r)
      .set({ repliedAt: dbClockUtc() })
      .where(and(inArray(r.id, latest), isNull(r.repliedAt)))
      .returning({ id: r.id });
    return stamped.length > 0;
  } catch (error) {
    logger.warn(
      { ...safeErrorInfo(error), connectionId: input.connectionId },
      "WhatsApp campaign reply could not be recorded",
    );
    return false;
  }
}

/** Driver errors embed query parameters (phone numbers): class and code only. */
function safeErrorInfo(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  const code =
    typeof cause === "object" && cause !== null && "code" in cause
      ? cause.code
      : undefined;
  return {
    errorName: error instanceof Error ? error.name : "Error",
    errorCode: typeof code === "string" ? code : null,
  };
}
