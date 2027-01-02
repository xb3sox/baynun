/**
 * The worker side of outbound call campaigns (issue #530): starts campaigns,
 * places due calls and settles each call's result. Free of the chat
 * pipeline, so the worker bundle does not load it; `campaigns.ts` holds the
 * owner actions and the live call, and re-exports this module.
 */
import { and, asc, eq, inArray, isNotNull, lte, sql } from "@workspace/db";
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
import { logger } from "@workspace/shared/logger";

import { aiConfig, resolveLanguageModel } from "../ai/provider";
import { recordAuditEvent } from "../audit/service";
import { calculateModelCostUsd } from "../chat/model-gateway";
import { contactFilterSql } from "../contacts/filters";
import { judgeMissionGoal } from "../missions/ai";
import { isMissionsEnabled } from "../missions/enabled";
import { endInboundCall } from "./call-end";
import { CALLING_HOURS_LIMIT, nextCallTime } from "./calling-hours";
import {
  contactOptedOutSql,
  isContactOptedOut,
  recordVoiceOptOut,
} from "./consent";
import { getVoiceDialer } from "./dialer";
import { getVoiceMinuteQuota, hasLiveVoiceReservation } from "./metering";
import { getVoiceProviders } from "./providers";

import type { TranscriptLine } from "../analysis/extract";
import type { AuditTx } from "../audit/service";
import type { CallingWindow } from "./calling-hours";
import type { VoiceDialer } from "./dialer";
import type { LanguageModel } from "ai";

// The worker turns the loop on once a dialer is configured (#481).
export { getVoiceDialer };

type CampaignRow = typeof voiceCampaign.$inferSelect;
type CampaignContactRow = typeof voiceCampaignContact.$inferSelect;
type CallRow = typeof voiceCall.$inferSelect;

/** Longest call, as inbound calls (`MAX_CALL_MINUTES` in `service.ts`). */
const MAX_CALL_MINUTES = 30;
/** Saudi numbers (E.164), the only ones campaigns call. */
const SAUDI_E164_SQL = "^\\+966[0-9]{6,12}$";

/** Contacts claimed per pass. */
export const VOICE_CAMPAIGN_BATCH_SIZE = 10;
/** A claimed contact is someone else's to retry after this. */
const LEASE_MS = 2 * 60_000;
/** A placed call with no end reported after this is counted as lost. */
const LOST_CALL_MS = (MAX_CALL_MINUTES + 5) * 60_000;
const CAMPAIGNS_PER_PASS = 5;
/**
 * A contact waits this long when live calls hold the rest of the month's
 * minutes (#903): their unused reservations return when they end.
 */
const QUOTA_BUSY_RETRY_MS = 5 * 60_000;
/** The agent is paused: look again this much later. */
const AGENT_PAUSED_RETRY_MS = 15 * 60_000;

/** Saudi numbers are held to the Riyadh limit whatever the campaign zone. */
const SAUDI_WINDOW: CallingWindow = {
  ...CALLING_HOURS_LIMIT,
  days: [0, 1, 2, 3, 4, 5, 6],
  timeZone: "Asia/Riyadh",
};

export function stopQueued(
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
      sql`${contact.phone} ~ ${SAUDI_E164_SQL}`,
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
        // Only a number proven to be the workspace's calls out (#751).
        isNotNull(voiceNumber.verifiedAt),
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
  // Nobody is rung while the agent that would talk is paused.
  const [caller] = await db
    .select({ status: agent.status })
    .from(agent)
    .where(
      and(eq(agent.id, number.agentId), eq(agent.workspaceId, row.workspaceId)),
    );
  if (caller?.status === "paused") {
    await db
      .update(voiceCampaignContact)
      .set({ nextCallAt: new Date(now.getTime() + AGENT_PAUSED_RETRY_MS) })
      .where(
        and(
          eq(voiceCampaignContact.id, row.id),
          eq(voiceCampaignContact.status, "queued"),
        ),
      );
    return "deferred";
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
    if (allowedMinutes <= 0) {
      // Live calls may still return reserved minutes: wait, do not fail.
      // A call older than a lost one cannot, so this never waits forever.
      const isBusy = await hasLiveVoiceReservation(
        row.workspaceId,
        new Date(now.getTime() - LOST_CALL_MS),
        now,
        tx,
      );
      return isBusy ? ("quota_busy" as const) : ("no_minutes" as const);
    }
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
  if (placed === "quota_busy") {
    await db
      .update(voiceCampaignContact)
      .set({ nextCallAt: new Date(now.getTime() + QUOTA_BUSY_RETRY_MS) })
      .where(
        and(
          eq(voiceCampaignContact.id, row.id),
          eq(voiceCampaignContact.status, "queued"),
        ),
      );
    return "deferred";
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
    logger.error(
      { errorName: error instanceof Error ? error.name : "Error", callId },
      "Outbound call failed",
    );
    await endOutboundCall(
      callId,
      { status: "failed", reason: "dial_failed" },
      { now, model: null },
    );
    return "failed";
  }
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
