/**
 * Outbound AI call campaigns (issue #530).
 *
 * The owner picks one of the workspace's numbers (its agent talks), a
 * contact segment, a goal, an opening sentence, calling hours and days, and
 * a retry rule. The worker pass (`runVoiceCampaignPass`) starts new
 * campaigns (the segment's contacts with a phone number; opted-out ones are
 * skipped), then places due calls through the #481 dialer: only inside the
 * calling window, only while the contact has not opted out on any channel,
 * and only with plan minutes reserved. The bridge runs `handleOutboundCall`
 * when the callee answers and `endOutboundCall` when a call ends. Each
 * contact ends with one result: goal reached, follow-up needed, answered,
 * no answer (every attempt), opted out, skipped or stopped.
 *
 * Calls stay refused while no telephony or speech provider is configured.
 */
import * as z from "zod";

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  lte,
  sql,
} from "@workspace/db";
import {
  agent,
  aiCostEvent,
  contact,
  contactSegment,
  conversation,
  message,
  voiceCall,
  voiceCampaign,
  voiceCampaignContact,
  voiceNumber,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { aiConfig, resolveLanguageModel } from "../ai/provider";
import { recordAuditEvent } from "../audit/service";
import { calculateModelCostUsd } from "../chat/model-gateway";
import { contactFilterSql } from "../contacts/filters";
import { recordVisitorMessage } from "../escalation/handoff";
import { judgeMissionGoal } from "../missions/ai";
import { isMissionsEnabled } from "../missions/enabled";
import { isValidTimeZone } from "../missions/quiet-hours";
import { safeErrorInfo } from "../whatsapp/service";
import {
  CALLING_HOURS_LIMIT,
  DEFAULT_CALLING_DAYS,
  nextCallTime,
} from "./calling-hours";
import {
  contactOptedOutSql,
  isCallOptOutRequest,
  isContactOptedOut,
  recordVoiceOptOut,
} from "./consent";
import { getVoiceDialer } from "./dialer";
import { getVoiceMinuteQuota } from "./metering";
import { getVoiceProviders } from "./providers";
import {
  E164_PATTERN,
  endInboundCall,
  MAX_CALL_MINUTES,
  respondToCaller,
  voiceLanguageOf,
} from "./service";
import { runVoiceSession } from "./session";

import type { TranscriptLine } from "../analysis/extract";
import type { AuditTx } from "../audit/service";
import type { CallingWindow } from "./calling-hours";
import type { VoiceDialer } from "./dialer";
import type { CallTransport, VoiceProviders } from "./providers";
import type { VoiceActor } from "./service";
import type { VoiceSessionEvent } from "./session";
import type { LanguageModel } from "ai";

// The worker turns the loop on once a dialer is configured (#481).
export { getVoiceDialer };

type CampaignRow = typeof voiceCampaign.$inferSelect;
type CampaignContactRow = typeof voiceCampaignContact.$inferSelect;
type CallRow = typeof voiceCall.$inferSelect;
type AgentRow = typeof agent.$inferSelect;

/** Contacts claimed per pass. */
export const VOICE_CAMPAIGN_BATCH_SIZE = 10;
/** A claimed contact is someone else's to retry after this. */
const LEASE_MS = 2 * 60_000;
/** A placed call with no end reported after this is counted as lost. */
const LOST_CALL_MS = (MAX_CALL_MINUTES + 5) * 60_000;
const CAMPAIGNS_PER_PASS = 5;

/** Saudi numbers are held to the Riyadh limit whatever the campaign zone. */
const SAUDI_WINDOW: CallingWindow = {
  ...CALLING_HOURS_LIMIT,
  days: [0, 1, 2, 3, 4, 5, 6],
  timeZone: "Asia/Riyadh",
};

const OPT_OUT_HINT = {
  ar: "إذا ما تبي نتصل عليك مرة ثانية، قل: توقف.",
  en: "If you'd rather not get these calls, just say stop.",
} as const;

const OPT_OUT_GOODBYE = {
  ar: "أبشر، ما راح نتصل عليك مرة ثانية. مع السلامة.",
  en: "Understood, we won't call you again. Goodbye.",
} as const;

// ---------------------------------------------------------------------------
// Owner actions
// ---------------------------------------------------------------------------

export const createVoiceCampaignSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    goal: z.string().trim().min(3).max(500),
    openingText: z.string().trim().min(3).max(500),
    voiceNumberId: z.string().trim().min(1).max(128),
    segmentId: z.string().trim().min(1).max(128),
    maxAttempts: z.number().int().min(1).max(5).default(2),
    retryAfterMinutes: z.number().int().min(15).max(10_080).default(120),
    callingHours: z
      .object({
        start: z.number().int().min(CALLING_HOURS_LIMIT.start).max(23),
        end: z.number().int().min(1).max(CALLING_HOURS_LIMIT.end),
      })
      .refine((h) => h.start < h.end, {
        message: "Calling hours must end after they start",
      })
      .default({ ...CALLING_HOURS_LIMIT }),
    callingDays: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .default([...DEFAULT_CALLING_DAYS])
      .transform((days) => [...new Set(days)].sort((a, b) => a - b)),
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine(isValidTimeZone, { message: "Unknown time zone" })
      .default("Asia/Riyadh"),
  })
  .strict();

export type CreateVoiceCampaignInput = z.infer<
  typeof createVoiceCampaignSchema
>;

function notFound(what: string): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: `${what} not found`,
  });
}

function conflict(code: string, text: string): HttpException {
  return new HttpException(HttpStatusCode.CONFLICT, { code, message: text });
}

function audit(
  actor: VoiceActor,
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
      resourceType: "voice_campaign",
      resourceId,
      diff,
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
    },
    tx,
  );
}

export function serializeVoiceCampaign(
  row: CampaignRow,
  stats: Record<string, number> = {},
) {
  return {
    id: row.id,
    name: row.name,
    goal: row.goal,
    openingText: row.openingText,
    voiceNumberId: row.voiceNumberId,
    segmentId: row.segmentId,
    maxAttempts: row.maxAttempts,
    retryAfterMinutes: row.retryAfterMinutes,
    callingHours: { start: row.callingStart, end: row.callingEnd },
    callingDays: row.callingDays,
    timezone: row.timezone,
    status: row.status,
    statusReason: row.statusReason,
    contactCount: row.contactCount,
    stats,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
  };
}

/** Starts a campaign; the worker resolves the segment on its next pass. */
export async function createVoiceCampaign(
  actor: VoiceActor,
  input: CreateVoiceCampaignInput,
) {
  if (!getVoiceProviders() || !getVoiceDialer()) {
    throw conflict(
      "voice.providers_unavailable",
      "Outbound calls need a telephony and speech provider",
    );
  }
  const row = await db.transaction(async (tx) => {
    const [number] = await tx
      .select({ id: voiceNumber.id, status: voiceNumber.status })
      .from(voiceNumber)
      .where(
        and(
          eq(voiceNumber.id, input.voiceNumberId),
          eq(voiceNumber.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1);
    if (!number) throw notFound("Phone number");
    if (number.status !== "connected") {
      throw conflict("voice.number_disabled", "The phone number is disabled");
    }
    const [segment] = await tx
      .select({ id: contactSegment.id })
      .from(contactSegment)
      .where(
        and(
          eq(contactSegment.id, input.segmentId),
          eq(contactSegment.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1);
    if (!segment) throw notFound("Segment");

    const [created] = await tx
      .insert(voiceCampaign)
      .values({
        workspaceId: actor.workspaceId,
        name: input.name,
        goal: input.goal,
        openingText: input.openingText,
        voiceNumberId: number.id,
        segmentId: segment.id,
        maxAttempts: input.maxAttempts,
        retryAfterMinutes: input.retryAfterMinutes,
        callingStart: input.callingHours.start,
        callingEnd: input.callingHours.end,
        callingDays: input.callingDays,
        timezone: input.timezone,
        createdBy: actor.userId,
      })
      .returning();
    if (!created) throw new Error("Voice campaign could not be stored");
    await audit(
      actor,
      "voice.campaign_created",
      created.id,
      {
        voiceNumberId: number.id,
        segmentId: segment.id,
        maxAttempts: input.maxAttempts,
        retryAfterMinutes: input.retryAfterMinutes,
        callingHours: input.callingHours,
        callingDays: input.callingDays,
        timezone: input.timezone,
      },
      tx,
    );
    return created;
  });
  return serializeVoiceCampaign(row);
}

async function statsOf(campaignIds: string[]) {
  const stats = new Map<string, Record<string, number>>();
  if (campaignIds.length === 0) return stats;
  const rows = await db
    .select({
      campaignId: voiceCampaignContact.campaignId,
      status: voiceCampaignContact.status,
      count: sql<number>`count(*)::int`,
    })
    .from(voiceCampaignContact)
    .where(inArray(voiceCampaignContact.campaignId, campaignIds))
    .groupBy(voiceCampaignContact.campaignId, voiceCampaignContact.status);
  for (const row of rows) {
    const entry = stats.get(row.campaignId) ?? {};
    entry[row.status] = row.count;
    stats.set(row.campaignId, entry);
  }
  return stats;
}

export async function listVoiceCampaigns(workspaceId: string) {
  const rows = await db
    .select()
    .from(voiceCampaign)
    .where(eq(voiceCampaign.workspaceId, workspaceId))
    .orderBy(desc(voiceCampaign.createdAt))
    .limit(100);
  const stats = await statsOf(rows.map((r) => r.id));
  return rows.map((r) => serializeVoiceCampaign(r, stats.get(r.id)));
}

/** One campaign and its result per contact. */
export async function getVoiceCampaign(
  workspaceId: string,
  campaignId: string,
) {
  const [row] = await db
    .select()
    .from(voiceCampaign)
    .where(
      and(
        eq(voiceCampaign.id, campaignId),
        eq(voiceCampaign.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!row) throw notFound("Campaign");
  const contacts = await db
    .select({
      contactId: voiceCampaignContact.contactId,
      name: contact.name,
      phone: voiceCampaignContact.phone,
      status: voiceCampaignContact.status,
      statusReason: voiceCampaignContact.statusReason,
      attempts: voiceCampaignContact.attempts,
      answered: voiceCampaignContact.answered,
      nextCallAt: voiceCampaignContact.nextCallAt,
      lastCallId: voiceCampaignContact.lastCallId,
      lastCalledAt: voiceCampaignContact.lastCalledAt,
      conversationId: voiceCall.conversationId,
      completedAt: voiceCampaignContact.completedAt,
    })
    .from(voiceCampaignContact)
    .innerJoin(contact, eq(contact.id, voiceCampaignContact.contactId))
    .leftJoin(voiceCall, eq(voiceCall.id, voiceCampaignContact.lastCallId))
    .where(
      and(
        eq(voiceCampaignContact.campaignId, row.id),
        eq(voiceCampaignContact.workspaceId, workspaceId),
      ),
    )
    .orderBy(asc(voiceCampaignContact.createdAt), asc(voiceCampaignContact.id))
    .limit(5_000);
  const stats = await statsOf([row.id]);
  return {
    campaign: serializeVoiceCampaign(row, stats.get(row.id)),
    contacts,
  };
}

/** Stops a running campaign: no new call is placed; live calls finish. */
export async function cancelVoiceCampaign(
  actor: VoiceActor,
  campaignId: string,
  now: Date = new Date(),
) {
  const row = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(voiceCampaign)
      .where(
        and(
          eq(voiceCampaign.id, campaignId),
          eq(voiceCampaign.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1)
      .for("update");
    if (!current) throw notFound("Campaign");
    if (current.status !== "running") {
      throw conflict("voice.campaign_not_running", "The campaign has ended");
    }
    const [updated] = await tx
      .update(voiceCampaign)
      .set({ status: "cancelled", completedAt: now })
      .where(eq(voiceCampaign.id, current.id))
      .returning();
    await stopQueued(tx, current.id, "campaign_cancelled", now);
    await audit(actor, "voice.campaign_cancelled", current.id, {}, tx);
    return updated ?? current;
  });
  return serializeVoiceCampaign(row);
}

function stopQueued(
  tx: AuditTx | typeof db,
  campaignId: string,
  reason: string,
  now: Date,
) {
  return tx
    .update(voiceCampaignContact)
    .set({ status: "stopped", statusReason: reason, completedAt: now })
    .where(
      and(
        eq(voiceCampaignContact.campaignId, campaignId),
        eq(voiceCampaignContact.status, "queued"),
      ),
    );
}

// ---------------------------------------------------------------------------
// Worker pass
// ---------------------------------------------------------------------------

export interface VoiceCampaignPassOptions {
  workspaceId?: string;
  now?: Date;
  batchSize?: number;
  /** Defaults to the deployment's dialer (null until #481). */
  dialer?: VoiceDialer | null;
  /** Judges answered calls; defaults to the utility model when live. */
  model?: LanguageModel | null;
}

export interface VoiceCampaignPassResult {
  started: number;
  claimed: number;
  dialed: number;
  deferred: number;
  finished: number;
  failed: number;
  completed: number;
}

export async function runVoiceCampaignPass(
  options: VoiceCampaignPassOptions = {},
): Promise<VoiceCampaignPassResult> {
  // The real clock is read again for each contact: a slow pass must never
  // dial past the calling window. Tests pin it with `now`.
  const clock = () => options.now ?? new Date();
  const now = clock();
  const dialer =
    options.dialer === undefined ? getVoiceDialer() : options.dialer;
  const result: VoiceCampaignPassResult = {
    started: 0,
    claimed: 0,
    dialed: 0,
    deferred: 0,
    finished: 0,
    failed: 0,
    completed: 0,
  };

  for (let i = 0; i < CAMPAIGNS_PER_PASS; i += 1) {
    if (!(await startNextCampaign(options.workspaceId, now))) break;
    result.started += 1;
  }

  const claimed = await claimDueContacts(
    options.workspaceId,
    now,
    options.batchSize ?? VOICE_CAMPAIGN_BATCH_SIZE,
  );
  result.claimed = claimed.length;
  for (const row of claimed) {
    try {
      const outcome = await processContact(row, {
        now: clock(),
        dialer,
        model: options.model,
      });
      result[outcome] += 1;
    } catch (error) {
      // The lease expires and a later pass tries again.
      result.failed += 1;
      logger.error(
        { errorName: error instanceof Error ? error.name : "Error" },
        "Voice campaign contact could not be processed",
      );
    }
  }

  result.completed = await completeFinishedCampaigns(options.workspaceId, now);
  return result;
}

const utc = (at: Date) =>
  sql`(${at.toISOString()}::timestamptz at time zone 'utc')`;

const E164_SQL = E164_PATTERN.source;

async function startNextCampaign(
  workspaceId: string | undefined,
  now: Date,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(voiceCampaign)
      .where(
        and(
          eq(voiceCampaign.status, "running"),
          sql`${voiceCampaign.startedAt} is null`,
          workspaceId ? eq(voiceCampaign.workspaceId, workspaceId) : undefined,
        ),
      )
      .orderBy(asc(voiceCampaign.createdAt), asc(voiceCampaign.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!row) return false;
    // Campaigns of one workspace start one at a time, so a contact is never
    // queued by two campaigns started at once.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`voice-campaign-start:${row.workspaceId}`}))`,
    );

    const [segment] = row.segmentId
      ? await tx
          .select({ filter: contactSegment.filter })
          .from(contactSegment)
          .where(
            and(
              eq(contactSegment.id, row.segmentId),
              eq(contactSegment.workspaceId, row.workspaceId),
            ),
          )
          .limit(1)
      : [];
    const number = await liveNumber(tx, row);
    if (!segment || !number) {
      await tx
        .update(voiceCampaign)
        .set({
          status: "failed",
          statusReason: number ? "segment_deleted" : "number_unavailable",
          startedAt: now,
          completedAt: now,
        })
        .where(eq(voiceCampaign.id, row.id));
      return true;
    }

    const optedOut = contactOptedOutSql(row.workspaceId, sql`${contact.id}`);
    // A contact already being called by another running campaign waits.
    const busy = sql`exists (select 1 from ${voiceCampaignContact} vc2
      join ${voiceCampaign} c2 on c2.id = vc2.campaign_id
      where vc2.workspace_id = ${row.workspaceId} and vc2.contact_id = ${contact.id}
        and c2.status = 'running' and c2.id <> ${row.id}
        and vc2.status in ('queued', 'calling'))`;
    const members = and(
      eq(contact.workspaceId, row.workspaceId),
      // Saudi numbers only: calling hours are held to Riyadh time, and no
      // other country's rules are implemented yet.
      sql`${contact.phone} ~ ${E164_SQL} and ${contact.phone} like '+966%'`,
      contactFilterSql(row.workspaceId, segment.filter),
    );
    const inserted = await tx.execute<{ status: string }>(sql`
      insert into ${voiceCampaignContact} (id, workspace_id, campaign_id, contact_id, phone, status, status_reason, next_call_at, completed_at)
      select replace(gen_random_uuid()::text, '-', ''), ${row.workspaceId}, ${row.id}, ${contact.id}, ${contact.phone},
        case when ${optedOut} or ${busy} then 'skipped'::voice_campaign_contact_status
          else 'queued'::voice_campaign_contact_status end,
        case when ${optedOut} then 'contact_opted_out'
          when ${busy} then 'in_other_campaign' end,
        ${utc(nextCallTime(now, windowOf(row)))},
        case when ${optedOut} or ${busy} then ${utc(now)} end
      from ${contact}
      where ${members}
      on conflict (campaign_id, contact_id) do nothing
      returning status
    `);
    await tx
      .update(voiceCampaign)
      .set({ startedAt: now, contactCount: inserted.length })
      .where(eq(voiceCampaign.id, row.id));
    await recordAuditEvent(
      {
        workspaceId: row.workspaceId,
        actorType: "system",
        action: "voice.campaign_started",
        resourceType: "voice_campaign",
        resourceId: row.id,
        diff: {
          contacts: inserted.length,
          skipped: inserted.filter((r) => r.status === "skipped").length,
        },
      },
      tx,
    );
    return true;
  });
}

/** Leases due contacts: queued calls, and placed calls never reported. */
async function claimDueContacts(
  workspaceId: string | undefined,
  now: Date,
  limit: number,
): Promise<CampaignContactRow[]> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ row: voiceCampaignContact })
      .from(voiceCampaignContact)
      .innerJoin(
        voiceCampaign,
        eq(voiceCampaign.id, voiceCampaignContact.campaignId),
      )
      .where(
        and(
          inArray(voiceCampaignContact.status, ["queued", "calling"]),
          lte(voiceCampaignContact.nextCallAt, now),
          isNotNull(voiceCampaign.startedAt),
          workspaceId
            ? eq(voiceCampaignContact.workspaceId, workspaceId)
            : undefined,
        ),
      )
      .orderBy(
        asc(voiceCampaignContact.nextCallAt),
        asc(voiceCampaignContact.id),
      )
      .limit(limit)
      .for("update", { of: voiceCampaignContact, skipLocked: true });
    if (due.length === 0) return [];
    const lease = new Date(now.getTime() + LEASE_MS);
    await tx
      .update(voiceCampaignContact)
      .set({ nextCallAt: lease })
      .where(
        inArray(
          voiceCampaignContact.id,
          due.map(({ row }) => row.id),
        ),
      );
    return due.map(({ row }) => ({ ...row, nextCallAt: lease }));
  });
}

async function completeFinishedCampaigns(
  workspaceId: string | undefined,
  now: Date,
): Promise<number> {
  const done = await db
    .update(voiceCampaign)
    .set({ status: "completed", completedAt: now })
    .where(
      and(
        eq(voiceCampaign.status, "running"),
        isNotNull(voiceCampaign.startedAt),
        workspaceId ? eq(voiceCampaign.workspaceId, workspaceId) : undefined,
        sql`not exists (select 1 from ${voiceCampaignContact} vc
          where vc.campaign_id = ${voiceCampaign.id} and vc.status in ('queued', 'calling'))`,
      ),
    )
    .returning({ id: voiceCampaign.id });
  return done.length;
}

function windowOf(row: CampaignRow): CallingWindow {
  return {
    start: row.callingStart,
    end: row.callingEnd,
    days: row.callingDays,
    timeZone: row.timezone,
  };
}

/** The first moment at or after `at` this contact may be called. */
export function allowedCallTime(
  at: Date,
  window: CallingWindow,
  phone: string,
): Date {
  let candidate = at;
  for (let i = 0; i < 8; i += 1) {
    candidate = nextCallTime(candidate, window);
    if (!phone.startsWith("+966")) return candidate;
    const saudi = nextCallTime(candidate, SAUDI_WINDOW);
    if (saudi.getTime() === candidate.getTime()) return candidate;
    candidate = saudi;
  }
  return candidate;
}

async function liveNumber(tx: AuditTx | typeof db, row: CampaignRow) {
  if (!row.voiceNumberId) return null;
  const [number] = await tx
    .select()
    .from(voiceNumber)
    .where(
      and(
        eq(voiceNumber.id, row.voiceNumberId),
        eq(voiceNumber.workspaceId, row.workspaceId),
        eq(voiceNumber.status, "connected"),
      ),
    )
    .limit(1);
  return number ?? null;
}

async function failCampaign(row: CampaignRow, reason: string, now: Date) {
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(voiceCampaign)
      .set({ status: "failed", statusReason: reason, completedAt: now })
      .where(
        and(eq(voiceCampaign.id, row.id), eq(voiceCampaign.status, "running")),
      )
      .returning({ id: voiceCampaign.id });
    if (!updated) return;
    await stopQueued(tx, row.id, `campaign_${reason}`, now);
    await recordAuditEvent(
      {
        workspaceId: row.workspaceId,
        actorType: "system",
        action: "voice.campaign_failed",
        resourceType: "voice_campaign",
        resourceId: row.id,
        diff: { reason },
      },
      tx,
    );
  });
}

/** Whether the contact still has the number the campaign calls. */
async function hasPhone(row: CampaignContactRow): Promise<boolean> {
  const [found] = await db
    .select({ id: contact.id })
    .from(contact)
    .where(
      and(
        eq(contact.id, row.contactId),
        eq(contact.workspaceId, row.workspaceId),
        eq(contact.phone, row.phone),
      ),
    )
    .limit(1);
  return Boolean(found);
}

/** Ends a claimed contact with a final result (if still unchanged). */
function finishContact(
  row: CampaignContactRow,
  status: CampaignContactRow["status"],
  reason: string | null,
  now: Date,
) {
  return db
    .update(voiceCampaignContact)
    .set({ status, statusReason: reason, completedAt: now })
    .where(
      and(
        eq(voiceCampaignContact.id, row.id),
        eq(voiceCampaignContact.status, row.status),
      ),
    );
}

async function processContact(
  row: CampaignContactRow,
  ctx: {
    now: Date;
    dialer: VoiceDialer | null;
    model?: LanguageModel | null;
  },
): Promise<"dialed" | "deferred" | "finished" | "failed"> {
  const { now } = ctx;
  // A placed call whose end was never reported: counted as lost.
  if (row.status === "calling") {
    if (row.lastCallId) {
      await endOutboundCall(
        row.lastCallId,
        { status: "failed", reason: "lost" },
        { now, model: ctx.model },
      );
    }
    return "finished";
  }

  const [campaign] = await db
    .select()
    .from(voiceCampaign)
    .where(eq(voiceCampaign.id, row.campaignId))
    .limit(1);
  if (!campaign || campaign.status !== "running") {
    await finishContact(row, "stopped", `campaign_${campaign?.status}`, now);
    return "finished";
  }
  if (await isContactOptedOut(row.workspaceId, row.contactId)) {
    await finishContact(row, "opted_out", "contact_opted_out", now);
    return "finished";
  }
  // Calls stay refused until the #481 providers exist.
  if (!ctx.dialer || !getVoiceProviders()) {
    await failCampaign(campaign, "providers_unavailable", now);
    return "failed";
  }
  const allowed = allowedCallTime(now, windowOf(campaign), row.phone);
  if (allowed.getTime() > now.getTime()) {
    await db
      .update(voiceCampaignContact)
      .set({ nextCallAt: allowed })
      .where(
        and(
          eq(voiceCampaignContact.id, row.id),
          eq(voiceCampaignContact.status, "queued"),
        ),
      );
    return "deferred";
  }
  const number = await liveNumber(db, campaign);
  if (!number) {
    await failCampaign(campaign, "number_unavailable", now);
    return "failed";
  }

  const dialer = ctx.dialer;
  const callId = crypto.randomUUID().replace(/-/g, "");
  const placed = await db.transaction(async (tx) => {
    // Quota check and reservation are atomic per workspace (as inbound).
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`voice-minutes:${row.workspaceId}`}))`,
    );
    const quota = await getVoiceMinuteQuota(row.workspaceId, now, tx);
    const allowedMinutes = Math.min(quota.remaining, MAX_CALL_MINUTES);
    if (allowedMinutes <= 0) return "no_minutes" as const;
    const [claimedRow] = await tx
      .update(voiceCampaignContact)
      .set({
        status: "calling",
        attempts: row.attempts + 1,
        lastCalledAt: now,
        nextCallAt: new Date(now.getTime() + LOST_CALL_MS),
      })
      .where(
        and(
          eq(voiceCampaignContact.id, row.id),
          eq(voiceCampaignContact.status, "queued"),
          eq(voiceCampaignContact.attempts, row.attempts),
          // Consent and the number are checked again in the same statement:
          // a STOP or a number change since the checks above wins.
          sql`not ${contactOptedOutSql(row.workspaceId, sql`${voiceCampaignContact.contactId}`)}`,
          sql`exists (select 1 from ${contact} c where c.id = ${voiceCampaignContact.contactId}
            and c.workspace_id = ${row.workspaceId} and c.phone = ${voiceCampaignContact.phone})`,
        ),
      )
      .returning({ id: voiceCampaignContact.id });
    if (!claimedRow) return "recheck" as const;
    await tx.insert(voiceCall).values({
      id: callId,
      workspaceId: row.workspaceId,
      voiceNumberId: number.id,
      contactId: row.contactId,
      direction: "outbound",
      provider: dialer.name,
      // Replaced by the provider's id once the call is placed.
      providerCallId: callId,
      fromNumber: number.phoneNumber,
      toNumber: row.phone,
      status: "ringing",
      startedAt: now,
      allowedMinutes,
    });
    await tx
      .update(voiceCampaignContact)
      .set({ lastCallId: callId })
      .where(eq(voiceCampaignContact.id, row.id));
    return allowedMinutes;
  });
  if (placed === "recheck") {
    // Taken by another pass, or consent / number changed: finish it then.
    if (await isContactOptedOut(row.workspaceId, row.contactId)) {
      await finishContact(row, "opted_out", "contact_opted_out", now);
    } else if (!(await hasPhone(row))) {
      await finishContact(row, "skipped", "phone_changed", now);
    }
    return "finished";
  }
  if (placed === "no_minutes") {
    await failCampaign(campaign, "no_minutes", now);
    return "failed";
  }

  try {
    const { providerCallId } = await dialer.placeCall({
      callId,
      from: number.phoneNumber,
      to: row.phone,
      maxDurationMs: placed * 60_000,
    });
    await db
      .update(voiceCall)
      .set({ providerCallId })
      .where(eq(voiceCall.id, callId));
    return "dialed";
  } catch (error) {
    logger.error({ ...safeErrorInfo(error), callId }, "Outbound call failed");
    await endOutboundCall(
      callId,
      { status: "failed", reason: "dial_failed" },
      { now, model: null },
    );
    return "failed";
  }
}

// ---------------------------------------------------------------------------
// The call itself
// ---------------------------------------------------------------------------

interface AnsweredOutboundCall {
  call: CallRow;
  foundAgent: AgentRow;
  campaign: CampaignRow;
  opening: string;
}

function languageOf(foundAgent: Pick<AgentRow, "branding">) {
  return voiceLanguageOf(foundAgent) === "en-US" ? "en" : "ar";
}

/**
 * The callee answered: opens the call's inbox thread with the campaign's
 * opening sentence (and how to stop calls). Null when the call is unknown,
 * already answered or ended, or its agent is inactive.
 */
export async function answerOutboundCall(
  callId: string,
  now: Date = new Date(),
): Promise<AnsweredOutboundCall | null> {
  const [found] = await db
    .select({ call: voiceCall, row: voiceCampaignContact })
    .from(voiceCall)
    .innerJoin(
      voiceCampaignContact,
      eq(voiceCampaignContact.lastCallId, voiceCall.id),
    )
    .where(
      and(
        eq(voiceCall.id, callId),
        eq(voiceCall.direction, "outbound"),
        eq(voiceCall.status, "ringing"),
      ),
    )
    .limit(1);
  if (!found) return null;
  const [campaign] = await db
    .select()
    .from(voiceCampaign)
    .where(eq(voiceCampaign.id, found.row.campaignId))
    .limit(1);
  const [foundAgent] = found.call.voiceNumberId
    ? await db
        .select({ agent })
        .from(voiceNumber)
        .innerJoin(agent, eq(agent.id, voiceNumber.agentId))
        .where(
          and(
            eq(voiceNumber.id, found.call.voiceNumberId),
            eq(agent.workspaceId, found.call.workspaceId),
            eq(agent.status, "active"),
          ),
        )
        .limit(1)
    : [];
  if (!campaign || !foundAgent) {
    await endOutboundCall(
      callId,
      { status: "failed", reason: "agent_inactive" },
      { now, model: null },
    );
    return null;
  }

  const lang = languageOf(foundAgent.agent);
  const opening = `${campaign.openingText} ${OPT_OUT_HINT[lang]}`;
  const call = await db.transaction(async (tx) => {
    const [conv] = await tx
      .insert(conversation)
      .values({
        workspaceId: found.call.workspaceId,
        agentId: foundAgent.agent.id,
        contactId: found.row.contactId,
        visitorId: `voice:${callId}`,
        channel: "voice",
        status: "active",
        handlingMode: "ai",
      })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("Call conversation could not be created");
    await tx.insert(message).values({
      conversationId: conv.id,
      senderType: "agent",
      content: opening,
      deliveryStatus: "sent",
      metadata: {
        channel: "voice",
        voice: { callId, voiceCampaignId: campaign.id },
      },
    });
    const [updated] = await tx
      .update(voiceCall)
      .set({ status: "in_progress", answeredAt: now, conversationId: conv.id })
      .where(and(eq(voiceCall.id, callId), eq(voiceCall.status, "ringing")))
      .returning();
    if (!updated) throw new Error("Call was answered twice");
    return updated;
  });
  await db
    .update(voiceCampaignContact)
    .set({ answered: true })
    .where(eq(voiceCampaignContact.id, found.row.id));
  return { call, foundAgent: foundAgent.agent, campaign, opening };
}

/**
 * One callee utterance: a request to stop calls is recorded at once (the
 * contact is opted out of calls, the reply says goodbye and `onStop` ends
 * the call); anything else is answered like an inbound caller.
 */
export async function respondToCallee(
  answered: AnsweredOutboundCall,
  utterance: string,
  options: {
    turn: number;
    signal?: AbortSignal;
    waitUntil?: (task: Promise<unknown>) => void;
    onStop: () => void;
  },
): Promise<string | null> {
  const { call, foundAgent } = answered;
  if (!isCallOptOutRequest(utterance) || !call.conversationId) {
    return respondToCaller(call, foundAgent, utterance, options);
  }
  const now = new Date();
  await recordVisitorMessage({
    workspaceId: call.workspaceId,
    conversationId: call.conversationId,
    content: utterance.trim().slice(0, 2_000),
    providerMessageId: `voice:${call.id}:${options.turn}`,
    metadata: { channel: "voice", type: "text", voice: { callId: call.id } },
  });
  if (call.contactId) {
    await recordVoiceOptOut({
      workspaceId: call.workspaceId,
      contactId: call.contactId,
      callId: call.id,
      eventAt: now,
    });
  }
  await db
    .update(voiceCampaignContact)
    .set({
      status: "opted_out",
      statusReason: "asked_on_call",
      answered: true,
      completedAt: now,
    })
    .where(
      and(
        eq(voiceCampaignContact.lastCallId, call.id),
        eq(voiceCampaignContact.status, "calling"),
      ),
    );
  const goodbye = OPT_OUT_GOODBYE[languageOf(foundAgent)];
  await db.insert(message).values({
    conversationId: call.conversationId,
    senderType: "agent",
    content: goodbye,
    deliveryStatus: "sent",
    metadata: { channel: "voice", voice: { callId: call.id } },
  });
  options.onStop();
  return goodbye;
}

export type OutboundCallOutcome =
  | { answered: false; reason: string }
  | { answered: true; callId: string; status: "completed" | "failed" };

/**
 * Runs one answered outbound call end to end (the #481 bridge calls this
 * with the call's audio): open, converse, then store the call and the
 * contact's result.
 */
export async function handleOutboundCall(input: {
  callId: string;
  transport: CallTransport;
  providers?: VoiceProviders;
  /** Judges the result; defaults to the utility model when live. */
  model?: LanguageModel | null;
  onEvent?: (event: VoiceSessionEvent) => void;
}): Promise<OutboundCallOutcome> {
  const providers = input.providers ?? getVoiceProviders();
  if (!providers) {
    await input.transport.hangup();
    await endOutboundCall(
      input.callId,
      { status: "failed", reason: "not_configured" },
      { model: null },
    );
    return { answered: false, reason: "not_configured" };
  }
  let answered: AnsweredOutboundCall | null = null;
  try {
    answered = await answerOutboundCall(input.callId);
  } catch (error) {
    logger.error(
      { ...safeErrorInfo(error), callId: input.callId },
      "Outbound voice call could not be answered",
    );
    await input.transport.hangup();
    await endOutboundCall(
      input.callId,
      { status: "failed", reason: "error" },
      { model: null },
    );
    return { answered: false, reason: "error" };
  }
  if (!answered) {
    await input.transport.hangup();
    return { answered: false, reason: "not_found" };
  }

  const limit = new AbortController();
  const timer = setTimeout(
    () => limit.abort(),
    answered.call.allowedMinutes * 60_000,
  );
  const pending: Array<Promise<unknown>> = [];
  let stopRequested = false;
  let status: "completed" | "failed" = "completed";
  let reason: string | undefined;
  let endedAt: Date | undefined;
  try {
    let turn = 0;
    await runVoiceSession({
      providers,
      transport: input.transport,
      language: voiceLanguageOf(answered.foundAgent),
      greeting: answered.opening,
      signal: limit.signal,
      onEvent: (event) => {
        input.onEvent?.(event);
        // The goodbye after a stop request was spoken: hang up.
        if (event.type === "reply" && stopRequested) limit.abort();
      },
      respond: (utterance, signal) =>
        respondToCallee(answered, utterance, {
          turn: ++turn,
          signal,
          waitUntil: (task) => pending.push(task),
          onStop: () => {
            stopRequested = true;
          },
        }),
    });
    endedAt = new Date();
    if (limit.signal.aborted) {
      reason = stopRequested ? "contact_opted_out" : "minutes_exhausted";
    }
  } catch (error) {
    endedAt = new Date();
    status = "failed";
    reason = "error";
    logger.error(
      { ...safeErrorInfo(error), callId: input.callId },
      "Outbound voice call failed",
    );
    await input.transport.hangup();
  } finally {
    clearTimeout(timer);
    await Promise.allSettled(pending);
    await endOutboundCall(
      input.callId,
      { status, reason },
      { now: endedAt, model: input.model },
    );
  }
  return { answered: true, callId: input.callId, status };
}

export interface OutboundCallEnd {
  /** `no_answer` and `busy` are for calls never answered. */
  status: "completed" | "failed" | "no_answer" | "busy";
  reason?: string;
}

/**
 * Ends an outbound call once (a second end is a no-op) and settles the
 * contact's result: an unanswered call is retried after the campaign's wait
 * (inside calling hours) until the attempts run out; an answered one is
 * judged against the goal on its transcript.
 */
export async function endOutboundCall(
  callId: string,
  outcome: OutboundCallEnd,
  options: { now?: Date; model?: LanguageModel | null } = {},
): Promise<CallRow | null> {
  const now = options.now ?? new Date();
  const [current] = await db
    .select()
    .from(voiceCall)
    .where(and(eq(voiceCall.id, callId), eq(voiceCall.direction, "outbound")))
    .limit(1);
  if (!current) return null;
  const reason = outcome.reason ?? outcome.status;
  if (!current.endedAt) {
    if (current.answeredAt) {
      // Never billed past the minutes it reserved (a lost call included).
      const cap = new Date(
        current.answeredAt.getTime() + current.allowedMinutes * 60_000,
      );
      await endInboundCall(
        callId,
        {
          status: outcome.status === "completed" ? "completed" : "failed",
          reason: outcome.reason,
        },
        now.getTime() > cap.getTime() ? cap : now,
      );
    } else {
      await db
        .update(voiceCall)
        .set({
          status: outcome.status === "failed" ? "failed" : "rejected",
          endReason: reason,
          endedAt: now,
          durationSeconds: 0,
          billedMinutes: 0,
        })
        .where(
          and(eq(voiceCall.id, callId), sql`${voiceCall.endedAt} is null`),
        );
    }
  }
  const [call] = await db
    .select()
    .from(voiceCall)
    .where(eq(voiceCall.id, callId))
    .limit(1);
  if (!call) return null;
  await settleContact(call, now, options.model);
  return call;
}

async function settleContact(
  call: CallRow,
  now: Date,
  modelOption: LanguageModel | null | undefined,
) {
  const [found] = await db
    .select({ row: voiceCampaignContact, campaign: voiceCampaign })
    .from(voiceCampaignContact)
    .innerJoin(
      voiceCampaign,
      eq(voiceCampaign.id, voiceCampaignContact.campaignId),
    )
    .where(
      and(
        eq(voiceCampaignContact.lastCallId, call.id),
        eq(voiceCampaignContact.status, "calling"),
      ),
    )
    .limit(1);
  if (!found) return;
  const { row, campaign } = found;

  let next: Partial<CampaignContactRow>;
  if (!call.answeredAt) {
    const reason = call.endReason ?? "no_answer";
    if (row.attempts < campaign.maxAttempts && campaign.status === "running") {
      next = {
        status: "queued",
        statusReason: reason,
        nextCallAt: allowedCallTime(
          new Date(now.getTime() + campaign.retryAfterMinutes * 60_000),
          windowOf(campaign),
          row.phone,
        ),
      };
    } else if (row.attempts < campaign.maxAttempts) {
      // Attempts were left, but the campaign was cancelled or failed.
      next = {
        status: "stopped",
        statusReason: `campaign_${campaign.status}`,
        completedAt: now,
      };
    } else {
      next = { status: "no_answer", statusReason: reason, completedAt: now };
    }
  } else {
    const verdict = await judgeCall(call, campaign, modelOption);
    if (verdict === "opt_out" && call.contactId) {
      await recordVoiceOptOut({
        workspaceId: call.workspaceId,
        contactId: call.contactId,
        callId: call.id,
        eventAt: now,
      });
    }
    next = {
      answered: true,
      completedAt: now,
      ...VERDICT_RESULT[verdict],
    };
  }
  await db
    .update(voiceCampaignContact)
    .set(next)
    .where(
      and(
        eq(voiceCampaignContact.id, row.id),
        eq(voiceCampaignContact.status, "calling"),
        eq(voiceCampaignContact.lastCallId, call.id),
      ),
    );
}

type CallVerdict =
  | "reached"
  | "declined"
  | "opt_out"
  | "open"
  | "no_reply"
  | "not_judged";

const VERDICT_RESULT: Record<
  CallVerdict,
  Pick<CampaignContactRow, "status" | "statusReason">
> = {
  reached: { status: "goal_reached", statusReason: null },
  declined: { status: "answered", statusReason: "declined" },
  opt_out: { status: "opted_out", statusReason: "asked_on_call" },
  open: { status: "follow_up", statusReason: null },
  no_reply: { status: "follow_up", statusReason: "no_reply" },
  // No live model, or it failed: a person decides.
  not_judged: { status: "follow_up", statusReason: "not_judged" },
};

async function judgeCall(
  call: CallRow,
  campaign: CampaignRow,
  modelOption: LanguageModel | null | undefined,
): Promise<CallVerdict> {
  if (!call.conversationId) return "no_reply";
  const rows = await db
    .select({ senderType: message.senderType, content: message.content })
    .from(message)
    .where(eq(message.conversationId, call.conversationId))
    .orderBy(asc(message.createdAt), asc(message.id))
    .limit(200);
  const transcript: TranscriptLine[] = rows.flatMap((r) =>
    r.senderType === "visitor" ||
    r.senderType === "agent" ||
    r.senderType === "human"
      ? [{ role: r.senderType, content: r.content }]
      : [],
  );
  if (!transcript.some((line) => line.role === "visitor")) return "no_reply";

  const modelName = aiConfig.utilityModel;
  const model =
    modelOption === undefined
      ? isMissionsEnabled()
        ? resolveLanguageModel(modelName)
        : null
      : modelOption;
  if (!model) return "not_judged";
  const result = await judgeMissionGoal({
    model,
    goal: campaign.goal,
    transcript,
  });
  await meterJudge(call, modelName, result.ok ? "completed" : result.status, {
    ...result.usage,
  });
  return result.ok ? result.judgment : "not_judged";
}

async function meterJudge(
  call: CallRow,
  modelName: string,
  status: "completed" | "aborted" | "errored",
  usage: { promptTokens: number; completionTokens: number },
) {
  if (usage.promptTokens <= 0 && usage.completionTokens <= 0) return;
  try {
    const [conv] = call.conversationId
      ? await db
          .select({ agentId: conversation.agentId })
          .from(conversation)
          .where(eq(conversation.id, call.conversationId))
          .limit(1)
      : [];
    await db.insert(aiCostEvent).values({
      workspaceId: call.workspaceId,
      agentId: conv?.agentId ?? null,
      model: modelName,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      estimatedCostUsd: calculateModelCostUsd(
        modelName,
        usage.promptTokens,
        usage.completionTokens,
      ).toFixed(6),
      status,
    });
  } catch (error) {
    logger.error(
      { errorName: error instanceof Error ? error.name : "Error" },
      "Recording call judgment usage failed",
    );
  }
}
