/**
 * Mission worker pass (issue #533), run by the worker's mission loop on the
 * existing `SKIP LOCKED` worker (ADR-008; the durable engine of ADR-021 is
 * not needed for this: each contact's whole state is its row).
 *
 * Each pass:
 * 1. starts new missions: resolves the segment into one row per contact with
 *    a phone (opted-out contacts are recorded `opted_out`, never messaged);
 * 2. claims due contacts (`next_action_at <= now`), the workspaces in turns,
 *    with SKIP LOCKED and a short lease, and for each one, in order:
 *    - opted out on the number -> `opted_out` (the outbox checks again);
 *    - a reply that came after an earlier mission here ended (#1120) -> the
 *      model reads it before the first message, for a no or a stop only;
 *    - a customer reply the model has not judged -> the model judges it
 *      against the goal: `goal_reached`, `declined`, `opted_out` (an
 *      explicit request to stop all messages, recorded as a WhatsApp
 *      opt-out on the number, issue #653), or the next follow-up after the
 *      thread has been quiet for `followUpAfterHours`;
 *    - all follow-ups sent and none answered in time -> `limit_reached`;
 *    - quiet hours -> wait for their end;
 *    - otherwise the next message: a model draft inside the 24h window, the
 *      mission's approved template outside it; held for staff approval when
 *      the approval rule says so; else queued in the WhatsApp outbox's bulk
 *      lane (customer replies go first);
 * 3. completes missions with no contact left to follow up.
 *
 * Telegram, Messenger and Instagram (issue #648) follow the same steps with
 * each channel's rules: only chats that already wrote to the bot or Page
 * are followed up (Telegram bots cannot write first); the opening message
 * is the owner's, follow-ups are model drafts (the owner's message if a
 * draft fails); Messenger and Instagram send nothing outside Meta's 24h
 * window (no message tag is used), so such a contact ends
 * `outside_service_window`. Messages are queued `pending` in the chat's
 * thread for that channel's outbox (`telegram-outbox`, `meta-outbox`),
 * which re-checks the send-time rules before each push. Their opt-out list
 * is `channel_opt_out` (STOP and START at ingest, and the judge's
 * `opt_out`), checked as WhatsApp's is.
 *
 * Idempotent: a send commits the message, its outbox job and the contact's
 * attempt counter in one transaction, guarded by the counter it read, so a
 * crash, a retry or a second worker never sends the same follow-up twice.
 * Model calls are metered and skipped over the workspace's AI spend cap.
 * Every write is also guarded by the claim's lease, so a reply that arrives
 * mid-pass (which reschedules the row) wins over the pass. Every time
 * comparison uses the injected clock, so tests run on a fake clock.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  max,
  ne,
  sql,
} from "@workspace/db";
import {
  agent,
  aiCostEvent,
  channelConnection,
  channelOptOut,
  contact,
  contactSegment,
  conversation,
  message,
  metaChannel,
  mission,
  missionContact,
  telegramChannel,
  whatsappOptOut,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { checkWorkspaceSpendCap } from "../abuse/service";
import { aiConfig, resolveLanguageModel } from "../ai/provider";
import { recordAuditEvent } from "../audit/service";
import { getMetaThreadState } from "../channels/meta/window";
import { recordChannelOptOut } from "../channels/opt-out";
import { calculateModelCostUsd } from "../chat/model-gateway";
import { contactFilterSql } from "../contacts/filters";
import {
  classifyOptKeyword,
  consentTimeOf,
  normalizeKeyword,
  recordOptOut,
} from "../whatsapp/opt-out";
import { sendWhatsAppMessage } from "../whatsapp/outbox";
import {
  DEFAULT_SEND_LIMITS,
  lockWhatsAppSends,
  whatsAppSendAllowance,
} from "../whatsapp/send-allowance";
import { renderTemplateBody } from "../whatsapp/templates";
import { findOrCreateWhatsAppThread } from "../whatsapp/thread";
import { isServiceWindowOpen, whatsappThreadKey } from "../whatsapp/window";
import {
  draftMissionFollowUp,
  judgeMissionGoal,
  MISSION_TRANSCRIPT_MAX_CHARS,
} from "./ai";
import { isMissionsEnabled } from "./enabled";
import { nextSendTime } from "./quiet-hours";
import { MISSION_SEND_BY_MS } from "./send-guard";
import {
  missionTargetId,
  recallMissionSends,
  sameMissionTarget,
  stopOpenContacts,
} from "./service";

import type { TranscriptLine } from "../analysis/extract";
import type { AuditTx } from "../audit/service";
import type { SendLimits } from "../whatsapp/send-allowance";
import type { MissionAiUsage, MissionJudgment } from "./ai";
import type { MissionChannel } from "./service";
import type { AnyColumn, SQL } from "@workspace/db";
import type { LanguageModel } from "ai";

type MissionRow = typeof mission.$inferSelect;
type ContactRow = typeof missionContact.$inferSelect;

const HOUR_MS = 60 * 60_000;
/**
 * A claimed contact is someone else's to retry after this: longer than the
 * slowest pass (10 contacts, 3 model calls each, 30 seconds a call).
 */
const LEASE_MS = 20 * 60_000;
/** A failed reply judgment is tried again this much later. */
const JUDGE_RETRY_MS = 15 * 60_000;
/** Over the AI spend cap: look again this much later. */
const SPEND_CAP_RETRY_MS = HOUR_MS;
/** The agent is paused: look again this much later. */
const AGENT_PAUSED_RETRY_MS = 15 * 60_000;
const MISSIONS_PER_PASS = 10;
/** Small: each contact may take three model calls inside the lease. */
export const MISSION_BATCH_SIZE = 10;
/** Batches a claim picks from: another worker may be claiming the first. */
const CLAIM_CHOICE = 3;
const TRANSCRIPT_MESSAGES = 30;
/**
 * Replies one judgment reads, and their characters: the rest of the
 * transcript is for what was said around them.
 */
const PART_REPLIES = 25;
const PART_CHARS = 7_000;
/**
 * Judgments of one contact in one pass, and one more when a no or a reached
 * goal ends it with replies left (see `MISSION_BATCH_SIZE`).
 */
const MAX_PARTS = 2;
/** The customer's latest short messages searched for a STOP or START. */
const KEYWORD_LOOKBACK = 1_000;
/** "Business: " and the line break. */
const LINE_CHARS = 11;

/** Judgments that may fail in a row before the contact is stopped. */
export const MAX_JUDGE_FAILURES = 3;
/** A full number (throttle or messaging limit): try again this much later. */
const THROTTLE_RETRY_MS = 60_000;
/** Free text only while the 24h window stays open at least this long. */
const WINDOW_MARGIN_MS = 30 * 60_000;

export { isMissionsEnabled };

type WorkspaceScope = string | string[];

const inScope = (column: AnyColumn, scope: WorkspaceScope | undefined) =>
  scope === undefined ? undefined : inArray(column, [scope].flat());

export interface MissionPassOptions {
  /** Only this workspace, or these (tests, scoped workers). */
  workspaceId?: WorkspaceScope;
  /** The pass's clock; default: now. */
  now?: Date;
  /** The model to call; default: the platform utility model. */
  model?: LanguageModel;
  /** The model name metered; default: the platform utility model's. */
  modelName?: string;
  batchSize?: number;
  /** Per-number throttle, shared with campaigns. */
  limits?: Partial<SendLimits>;
}

export interface MissionPassResult {
  started: number;
  claimed: number;
  sent: number;
  drafted: number;
  judged: number;
  /** Contacts that reached a final status this pass. */
  finished: number;
  deferred: number;
  failed: number;
  completed: number;
}

type ContactOutcome =
  | "sent"
  | "drafted"
  | "judged"
  | "finished"
  | "deferred"
  | "failed"
  | "waiting";

interface PassContext {
  /** The time this contact's processing started. */
  now: Date;
  /** The current time (the injected one in tests). */
  clock: () => Date;
  model: () => LanguageModel;
  modelName: string;
  limits: SendLimits;
}

export async function runMissionPass(
  options: MissionPassOptions = {},
): Promise<MissionPassResult> {
  const clock = () => options.now ?? new Date();
  const now = clock();
  const modelName = options.modelName ?? aiConfig.utilityModel;
  const ctx: PassContext = {
    now,
    clock,
    modelName,
    model: () => options.model ?? resolveLanguageModel(modelName),
    limits: { ...DEFAULT_SEND_LIMITS, ...options.limits },
  };
  const result: MissionPassResult = {
    started: 0,
    claimed: 0,
    sent: 0,
    drafted: 0,
    judged: 0,
    finished: 0,
    deferred: 0,
    failed: 0,
    completed: 0,
  };

  for (let i = 0; i < MISSIONS_PER_PASS; i += 1) {
    const started = await startNextMission(options.workspaceId, now);
    if (!started) break;
    result.started += 1;
  }

  const claimed = await claimDueContacts(
    options.workspaceId,
    now,
    options.batchSize ?? MISSION_BATCH_SIZE,
  );
  result.claimed = claimed.length;
  for (const row of claimed) {
    try {
      const outcome = await processContact(row, { ...ctx, now: clock() });
      if (outcome !== "waiting") result[outcome] += 1;
    } catch (error) {
      // The lease expires and a later pass tries again.
      result.failed += 1;
      logger.error(
        { errorName: error instanceof Error ? error.name : "Error" },
        "Mission contact could not be processed",
      );
    }
  }

  result.completed = await completeFinishedMissions(options.workspaceId, now);
  return result;
}

// ---------------------------------------------------------------------------
// Start, claim, complete
// ---------------------------------------------------------------------------

async function findLiveConnection(tx: AuditTx | typeof db, row: MissionRow) {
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
        eq(channelConnection.id, row.connectionId ?? ""),
        eq(channelConnection.workspaceId, row.workspaceId),
        eq(channelConnection.type, "whatsapp"),
      ),
    )
    .limit(1);
  return conn && conn.status !== "disabled" ? conn : null;
}

/** A Telegram, Messenger or Instagram mission's live bot or Page. */
async function findLiveChannel(
  tx: AuditTx | typeof db,
  row: MissionRow,
): Promise<{ id: string; agentId: string } | null> {
  if (row.channel === "telegram") {
    const [bot] = await tx
      .select({
        id: telegramChannel.id,
        agentId: telegramChannel.agentId,
        status: telegramChannel.status,
      })
      .from(telegramChannel)
      .where(
        and(
          eq(telegramChannel.id, row.telegramChannelId ?? ""),
          eq(telegramChannel.workspaceId, row.workspaceId),
        ),
      )
      .limit(1);
    return bot && bot.status !== "disabled" ? bot : null;
  }
  const [page] = await tx
    .select({
      id: metaChannel.id,
      agentId: metaChannel.agentId,
      status: metaChannel.status,
      instagramAccountId: metaChannel.instagramAccountId,
    })
    .from(metaChannel)
    .where(
      and(
        eq(metaChannel.id, row.metaChannelId ?? ""),
        eq(metaChannel.workspaceId, row.workspaceId),
      ),
    )
    .limit(1);
  if (!page || page.status === "disabled") return null;
  if (row.channel === "instagram" && !page.instagramAccountId) return null;
  return page;
}

/** The mission's live number, bot or Page (its id), or null. */
async function findLiveTarget(tx: AuditTx | typeof db, row: MissionRow) {
  if (row.channel === "whatsapp") {
    const conn = await findLiveConnection(tx, row);
    return conn ? conn.id : null;
  }
  const channel = await findLiveChannel(tx, row);
  return channel ? channel.id : null;
}

/** Thread keys of a bot's or Page's chats start with this prefix. */
function threadPrefix(row: MissionRow): string {
  const prefix = { telegram: "tg", messenger: "fb", instagram: "ig" } as const;
  return row.channel === "whatsapp"
    ? ""
    : `${prefix[row.channel]}:${missionTargetId(row)}:`;
}

/**
 * The contact wrote to this bot or Page (a chat that started the bot, a DM
 * to the Page): the only chats these channels let the business write to.
 */
const reachableSql = (row: MissionRow, contactId: SQL | string) => {
  const prefix = threadPrefix(row);
  return sql`exists (select 1 from ${conversation} rc
    join ${message} rm on rm.conversation_id = rc.id
    where rc.workspace_id = ${row.workspaceId} and rc.contact_id = ${contactId}
      and rc.channel = ${row.channel}
      and left(rc.visitor_id, ${prefix.length}) = ${prefix}
      and rm.sender_type = 'visitor')`;
};

/** `m` (a `mission` alias) follows up on the same number, bot or Page. */
const sameTargetSql = (alias: string, row: MissionRow) => {
  const m = sql.raw(alias);
  return sql`${m}.channel = ${row.channel}
    and coalesce(${m}.connection_id, ${m}.telegram_channel_id, ${m}.meta_channel_id) = ${missionTargetId(row)}`;
};

type LiveConnection = NonNullable<
  Awaited<ReturnType<typeof findLiveConnection>>
>;

async function failMission(parent: MissionRow, reason: string, now: Date) {
  await db.transaction(async (tx) => {
    const failed = await tx
      .update(mission)
      .set({ status: "failed", statusReason: reason, completedAt: now })
      .where(and(eq(mission.id, parent.id), eq(mission.status, "running")))
      .returning({ id: mission.id });
    if (failed.length === 0) return;
    await stopOpenContacts(
      tx,
      { workspaceId: parent.workspaceId, missionId: parent.id },
      reason,
    );
    await recordAuditEvent(
      {
        workspaceId: parent.workspaceId,
        actorType: "system",
        action: "mission.failed",
        resourceType: "mission",
        resourceId: parent.id,
        diff: { reason },
      },
      tx,
    );
  });
}

/** A pass time as a UTC `timestamp` (the schema stores UTC, no zone). */
const utc = (at: Date) =>
  sql`(${at.toISOString()}::timestamptz at time zone 'utc')`;

/** The contact declined some mission on this number, bot or Page. */
const endedSql = (
  row: MissionRow,
  contactId: SQL | string,
  status: "declined",
) => sql`exists (select 1 from ${missionContact} mcd
  join ${mission} md on md.id = mcd.mission_id
  where mcd.workspace_id = ${row.workspaceId} and mcd.contact_id = ${contactId}
    and ${sameTargetSql("md", row)} and mcd.status = ${status})`;

/** Opted out on the number (WhatsApp's list) or bot or Page (#648). */
const optedOutSql = (row: MissionRow, contactId: SQL | string) =>
  row.channel === "whatsapp"
    ? sql`exists (select 1 from ${whatsappOptOut} where ${and(
        eq(whatsappOptOut.workspaceId, row.workspaceId),
        eq(whatsappOptOut.connectionId, row.connectionId ?? ""),
        sql`${whatsappOptOut.contactId} = ${contactId}`,
        eq(whatsappOptOut.optedOut, true),
      )})`
    : sql`exists (select 1 from ${channelOptOut} where ${and(
        eq(channelOptOut.workspaceId, row.workspaceId),
        eq(channelOptOut.channel, row.channel),
        sql`coalesce(${channelOptOut.telegramChannelId}, ${channelOptOut.metaChannelId}) = ${missionTargetId(row)}`,
        sql`${channelOptOut.contactId} = ${contactId}`,
        eq(channelOptOut.optedOut, true),
      )})`;

/** Resolves one new mission's segment into contact rows, due now. */
async function startNextMission(
  scope: WorkspaceScope | undefined,
  now: Date,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(mission)
      .where(
        and(
          eq(mission.status, "running"),
          isNull(mission.startedAt),
          inScope(mission.workspaceId, scope),
        ),
      )
      .orderBy(asc(mission.createdAt), asc(mission.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!row) return false;

    const targetId = await findLiveTarget(tx, row);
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
    if (!targetId || !segment) {
      await tx
        .update(mission)
        .set({
          status: "failed",
          statusReason: targetId ? "segment_deleted" : "connection_disabled",
          startedAt: now,
          completedAt: now,
        })
        .where(eq(mission.id, row.id));
      return true;
    }

    const optedOut = optedOutSql(row, sql`${contact.id}`);
    // A contact who declined a mission on this number (bot, Page) is not
    // asked again, and one already followed up by another running mission
    // waits for it.
    const declined = endedSql(row, sql`${contact.id}`, "declined");
    const busy = sql`exists (select 1 from ${missionContact} mc2
      join ${mission} m2 on m2.id = mc2.mission_id
      where mc2.workspace_id = ${row.workspaceId} and mc2.contact_id = ${contact.id}
        and ${sameTargetSql("m2", row)} and m2.status = 'running' and m2.id <> ${row.id}
        and mc2.status in ('active', 'awaiting_approval'))`;
    // WhatsApp reaches a phone number; the other channels only chats that
    // wrote to the bot or Page first.
    const members = and(
      eq(contact.workspaceId, row.workspaceId),
      row.channel === "whatsapp"
        ? isNotNull(contact.phone)
        : reachableSql(row, sql`${contact.id}`),
      contactFilterSql(row.workspaceId, segment.filter),
    );
    // Up to where the person's replies here were read: a reply that came after
    // an earlier mission ended is judged before this one writes (#1120).
    const readUntil = sql`coalesce((
      select case when bool_or(mc3.attempts > 0) then max(mc3.evaluated_at) end
      from ${missionContact} mc3
      join ${mission} m3 on m3.id = mc3.mission_id
      where mc3.workspace_id = ${row.workspaceId} and mc3.contact_id = ${contact.id}
        and ${sameTargetSql("m3", row)}), ${utc(now)})`;
    const inserted = await tx.execute<{ status: string }>(sql`
      insert into ${missionContact} (id, workspace_id, mission_id, contact_id, status, status_reason, next_action_at, evaluated_at, completed_at)
      select replace(gen_random_uuid()::text, '-', ''), ${row.workspaceId}, ${row.id}, ${contact.id},
        case when ${optedOut} then 'opted_out'::mission_contact_status
          when ${declined} or ${busy} then 'skipped'::mission_contact_status
          else 'active'::mission_contact_status end,
        case when ${optedOut} then 'contact_opted_out'
          when ${declined} then 'contact_declined'
          when ${busy} then 'in_other_mission' end,
        ${utc(now)}, ${readUntil},
        case when ${optedOut} or ${declined} or ${busy} then ${utc(now)} end
      from ${contact}
      where ${members}
      on conflict (mission_id, contact_id) do nothing
      returning status
    `);
    await tx
      .update(mission)
      .set({ startedAt: now, contactCount: inserted.length })
      .where(eq(mission.id, row.id));
    await recordAuditEvent(
      {
        workspaceId: row.workspaceId,
        actorType: "system",
        action: "mission.started",
        resourceType: "mission",
        resourceId: row.id,
        diff: {
          contacts: inserted.length,
          optedOut: inserted.filter((r) => r.status === "opted_out").length,
        },
      },
      tx,
    );
    return true;
  });
}

/**
 * Leases a batch of due contacts of started, running missions. Workspaces take
 * turns (#1124): each one's longest-due contact, then each one's second, and
 * when they do not all fit, first the workspaces served longest ago.
 */
async function claimDueContacts(
  scope: WorkspaceScope | undefined,
  now: Date,
  limit: number,
): Promise<ContactRow[]> {
  return db.transaction(async (tx) => {
    const isDue = and(
      eq(missionContact.status, "active"),
      lte(missionContact.nextActionAt, now),
    );
    const isRunning = and(
      eq(mission.status, "running"),
      isNotNull(mission.startedAt),
    );
    const { workspaceId, nextActionAt, id } = missionContact;
    const next = await tx
      .select({ id })
      .from(missionContact)
      .innerJoin(mission, eq(mission.id, missionContact.missionId))
      .where(and(isDue, isRunning, inScope(workspaceId, scope)))
      .orderBy(
        sql`row_number() over (partition by ${workspaceId} order by ${nextActionAt}, ${id})`,
        // A claim marks the workspace's missions, below.
        sql`min(${mission.updatedAt}) over (partition by ${workspaceId})`,
        asc(nextActionAt),
        asc(id),
      )
      .limit(limit * CLAIM_CHOICE);
    if (next.length === 0) return [];
    const ids = next.map((row) => row.id);
    const due = await tx
      .select()
      .from(missionContact)
      // Due again: another worker may have claimed it before the lock.
      .where(and(inArray(id, ids), isDue))
      .orderBy(
        sql`array_position(array[${sql.join(
          ids.map((one) => sql`${one}`),
          sql`, `,
        )}]::text[], ${id})`,
      )
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length === 0) return [];
    const lease = new Date(now.getTime() + LEASE_MS);
    await tx
      .update(missionContact)
      .set({ nextActionAt: lease })
      .where(
        inArray(
          id,
          due.map((row) => row.id),
        ),
      );
    // Never waits: a cancel and a merge lock a mission before its contacts.
    const served = tx
      .select({ id: mission.id })
      .from(mission)
      .where(
        and(
          isRunning,
          inArray(mission.workspaceId, [
            ...new Set(due.map((row) => row.workspaceId)),
          ]),
        ),
      )
      .for("no key update", { skipLocked: true });
    await tx
      .update(mission)
      .set({ updatedAt: new Date() })
      .where(inArray(mission.id, served));
    return due.map((row) => ({ ...row, nextActionAt: lease }));
  });
}

async function completeFinishedMissions(
  scope: WorkspaceScope | undefined,
  now: Date,
): Promise<number> {
  const done = await db
    .update(mission)
    .set({ status: "completed", completedAt: now })
    .where(
      and(
        eq(mission.status, "running"),
        isNotNull(mission.startedAt),
        inScope(mission.workspaceId, scope),
        sql`not exists (select 1 from ${missionContact} where ${missionContact.missionId} = ${mission.id} and ${missionContact.status} in ('active', 'awaiting_approval'))`,
      ),
    )
    .returning({ id: mission.id });
  return done.length;
}

// ---------------------------------------------------------------------------
// One contact
// ---------------------------------------------------------------------------

/**
 * Updates the claimed row only if nobody changed it since the claim: still
 * active, same attempt count and still holding the lease (a reply, an
 * approval or another worker's claim moves `next_action_at`).
 */
async function updateClaimed(
  row: ContactRow,
  set: Partial<typeof missionContact.$inferInsert>,
  executor: AuditTx | typeof db = db,
): Promise<boolean> {
  const updated = await executor
    .update(missionContact)
    .set(set)
    .where(
      and(
        eq(missionContact.id, row.id),
        eq(missionContact.status, "active"),
        eq(missionContact.attempts, row.attempts),
        eq(missionContact.nextActionAt, row.nextActionAt),
      ),
    )
    .returning({ id: missionContact.id });
  return updated.length > 0;
}

/**
 * A final status; the contact's sends still in the outbox are withdrawn.
 * `readUntil`: the replies that ended it, so no later mission reads them again.
 */
async function finish(
  row: ContactRow,
  now: Date,
  status: ContactRow["status"],
  reason: string | null = null,
  readUntil: Date | null = row.evaluatedAt,
): Promise<ContactOutcome> {
  await db.transaction(async (tx) => {
    const ended = await updateClaimed(
      row,
      {
        status,
        statusReason: reason,
        draftKind: null,
        draftText: null,
        draftApproved: false,
        evaluatedAt: readUntil,
        completedAt: now,
      },
      tx,
    );
    if (ended) {
      await recallMissionSends(tx, {
        workspaceId: row.workspaceId,
        missionId: row.missionId,
        contactId: row.contactId,
      });
    }
  });
  return "finished";
}

const later = (row: ContactRow, at: Date) =>
  updateClaimed(row, { nextActionAt: at });

/** Where the next message goes: the number and template, or a chat. */
type SendTarget =
  | {
      channel: "whatsapp";
      conn: LiveConnection;
      template: typeof whatsappTemplate.$inferSelect;
    }
  | {
      channel: Exclude<MissionChannel, "whatsapp">;
      agentId: string;
      /** The chat's latest thread on the bot or Page. */
      conversationId: string;
    };

async function processContact(
  row: ContactRow,
  ctx: PassContext,
): Promise<ContactOutcome> {
  const { now } = ctx;
  const [parent] = await db
    .select()
    .from(mission)
    .where(
      and(
        eq(mission.id, row.missionId),
        eq(mission.workspaceId, row.workspaceId),
      ),
    )
    .limit(1);
  if (!parent || parent.status !== "running") return "waiting";

  let target: SendTarget;
  /** The chat the next message goes to. */
  let threadKey: string;
  /** Every chat of the contact on the number, bot or Page. */
  let threadKeys: string[];
  if (parent.channel === "whatsapp") {
    const conn = await findLiveConnection(db, parent);
    if (!conn) {
      await failMission(parent, "connection_disabled", now);
      return "finished";
    }
    const template = await liveTemplate(parent, conn.id);
    if (!template) {
      await failMission(parent, "template_unavailable", now);
      return "finished";
    }
    const [person] = await db
      .select({ phone: contact.phone })
      .from(contact)
      .where(
        and(
          eq(contact.id, row.contactId),
          eq(contact.workspaceId, row.workspaceId),
        ),
      )
      .limit(1);
    if (!person?.phone) return finish(row, now, "skipped", "no_phone");
    target = { channel: "whatsapp", conn, template };
    threadKey = whatsappThreadKey(conn.id, row.contactId);
    threadKeys = [threadKey];
  } else {
    const channel = await findLiveChannel(db, parent);
    if (!channel) {
      await failMission(parent, "connection_disabled", now);
      return "finished";
    }
    const threads = await chatThreads(parent, row.contactId);
    const [thread] = threads;
    if (!thread) return finish(row, now, "skipped", "not_reachable");
    target = {
      channel: parent.channel,
      agentId: channel.agentId,
      conversationId: thread.id,
    };
    threadKey = thread.visitorId;
    threadKeys = [...new Set(threads.map((one) => one.visitorId))];
  }
  const agentId =
    target.channel === "whatsapp" ? target.conn.agentId : target.agentId;

  const [flags] = await db.execute<{ optedOut: boolean; declined: boolean }>(
    sql`select ${optedOutSql(parent, row.contactId)} as "optedOut",
      ${endedSql(parent, row.contactId, "declined")} as declined`,
  );
  if (flags?.optedOut) {
    return finish(row, now, "opted_out", "contact_opted_out");
  }
  if (flags?.declined) {
    return finish(row, now, "skipped", "contact_declined");
  }

  const activity = await threadActivity(parent, threadKeys);
  const followUpMs = parent.followUpAfterHours * HOUR_MS;

  // 1. A reply nobody judged yet. A merged contact may have several chats:
  // the latest one must not hide a no in another.
  const unjudged = [...activity.inboundAt]
    .filter(([, at]) => !row.evaluatedAt || at > row.evaluatedAt)
    .map(([key]) => key);
  if (activity.lastInboundAt && unjudged.length > 0) {
    const word = await lastKeyword(parent, threadKeys);
    const start = word && typedKeyword(word) === "opt_in" ? word : null;
    // A STOP among the new replies, not undone by a later START, ends it
    // without a model call (ingest normally listed it already).
    if (target.channel !== "whatsapp") {
      const stop =
        !start && (!row.evaluatedAt || (word?.createdAt ?? 0) > row.evaluatedAt)
          ? word
          : null;
      if (stop) {
        await recordChannelOptOut({
          workspaceId: row.workspaceId,
          channel: target.channel,
          channelId: missionTargetId(parent),
          contactId: row.contactId,
          messageId: stop.id,
          eventAt: consentTimeOf(stop),
          optedOut: true,
          source: { kind: "keyword", keyword: normalizeKeyword(stop.content) },
        });
        return finish(
          row,
          now,
          "opted_out",
          "contact_opted_out",
          activity.lastInboundAt,
        );
      }
    }
    const { parts, readUntil, isAll } = await nextParts(
      parent,
      unjudged,
      row.evaluatedAt,
      start,
    );
    // Erased or moved meanwhile: the next pass looks again.
    if (parts.length === 0 || !readUntil) {
      await later(row, now);
      return "waiting";
    }
    const judge = async (part: ReplyPart): Promise<Verdict> => {
      const at = part.replies.at(-1)!.createdAt;
      const isLate = parent.startedAt && at <= parent.startedAt;
      const goal = isLate ? await earlierGoal(parent, row.contactId) : null;
      const read = goal === null ? parent : { ...parent, goal };
      const result = await judgeReply(row, read, part, start, agentId, ctx);
      // Written before this mission: only a no counts, never its goal.
      return isLate && result.verdict === "reached"
        ? { ...result, verdict: "open" }
        : result;
    };
    const verdicts: Verdict[] = [];
    for (const part of parts) verdicts.push(await judge(part));
    // It ends here with replies left, and after a no nobody reads them: at
    // least the latest may not hide a stop request.
    if (
      !isAll &&
      ["declined", "reached"].includes(strongest(verdicts).verdict)
    ) {
      const latest = await latestPart(parent, unjudged, readUntil, start);
      const result = latest && (await judge(latest));
      if (result?.verdict === "opt_out" || result?.verdict === "declined") {
        verdicts.push(result);
      }
    }
    const { verdict: judged, reply } = strongest(verdicts);
    if (judged === "deferred") {
      await later(row, new Date(now.getTime() + SPEND_CAP_RETRY_MS));
      return "deferred";
    }
    // The model call failed: judge this reply again later, never skip it,
    // and stop the contact after a few failures in a row.
    if (judged === "failed") {
      if (row.judgeFailures + 1 >= MAX_JUDGE_FAILURES) {
        await finish(row, now, "stopped", "judge_failed");
        return "failed";
      }
      await updateClaimed(row, {
        judgeFailures: row.judgeFailures + 1,
        nextActionAt: new Date(now.getTime() + JUDGE_RETRY_MS),
      });
      return "failed";
    }
    if (judged === "reached") {
      return finish(row, now, "goal_reached", null, readUntil);
    }
    if (judged === "declined") {
      return finish(row, now, "declined", null, readUntil);
    }
    if (judged === "opt_out") {
      // An explicit "stop messaging me" blocks campaigns too, stamped with
      // the judged message's own time: a START at or after it wins. Other
      // channels list it on the bot or Page (`channel_opt_out`).
      if (target.channel === "whatsapp") {
        await recordOptOut({
          workspaceId: row.workspaceId,
          connectionId: target.conn.id,
          contactId: row.contactId,
          messageId: reply.id,
          eventAt: consentTimeOf(reply),
          optedOut: true,
          source: { kind: "mission", missionId: row.missionId },
        });
      } else {
        await recordChannelOptOut({
          workspaceId: row.workspaceId,
          channel: target.channel,
          channelId: missionTargetId(parent),
          contactId: row.contactId,
          messageId: reply.id,
          eventAt: consentTimeOf(reply),
          optedOut: true,
          source: { kind: "mission", missionId: row.missionId },
        });
      }
      return finish(row, now, "opted_out", "contact_opted_out", readUntil);
    }
    const quietSince = activity.lastMessageAt ?? activity.lastInboundAt;
    await updateClaimed(row, {
      evaluatedAt: readUntil,
      judgeFailures: 0,
      draftKind: null,
      draftText: null,
      draftApproved: false,
      // Nothing sent yet: the opening message stays due. Replies are left to
      // read: they go first, on the next pass.
      nextActionAt:
        row.attempts === 0 || !isAll
          ? now
          : new Date(
              Math.max(quietSince.getTime() + followUpMs, now.getTime()),
            ),
    });
    return "judged";
  }

  // A paused agent writes to nobody; a stop request above still counts.
  const [sender] = await db
    .select({ status: agent.status })
    .from(agent)
    .where(and(eq(agent.id, agentId), eq(agent.workspaceId, row.workspaceId)))
    .limit(1);
  if (sender?.status === "paused") {
    await later(row, new Date(now.getTime() + AGENT_PAUSED_RETRY_MS));
    return "deferred";
  }

  // 2. Every follow-up went out and the wait after the last one is over.
  if (row.attempts >= parent.maxAttempts) {
    return finish(row, now, "limit_reached");
  }

  // 3. The thread is still busy (staff or the AI talking): wait for quiet.
  if (row.attempts > 0 && activity.lastMessageAt) {
    const quietAt = new Date(activity.lastMessageAt.getTime() + followUpMs);
    if (quietAt > now && !row.draftApproved) {
      await later(row, quietAt);
      return "waiting";
    }
  }

  // 4. Quiet hours.
  const sendAt = nextSendTime(now, {
    start: parent.quietStart,
    end: parent.quietEnd,
    timeZone: parent.timezone,
  });
  if (sendAt > now) {
    await later(row, sendAt);
    return "waiting";
  }

  // 5. The next message.
  // Free text only with time to spare: the bulk lane may hold it a while.
  // Telegram has no window; Messenger and Instagram send nothing outside it.
  const windowOpen = await isWindowOpen(
    target,
    activity.lastInboundAt,
    new Date(now.getTime() + WINDOW_MARGIN_MS),
    row.workspaceId,
  );
  if (!windowOpen && target.channel !== "whatsapp") {
    return finish(
      row,
      now,
      row.attempts === 0 ? "skipped" : "stopped",
      "outside_service_window",
    );
  }
  let kind: "template" | "text";
  let text: string;
  if (row.draftApproved && row.draftKind && row.draftText) {
    if (row.draftKind === "text" && !windowOpen) {
      // The window closed while it waited: draft again (as a template).
      await updateClaimed(row, {
        draftKind: null,
        draftText: null,
        draftApproved: false,
        nextActionAt: now,
      });
      return "waiting";
    }
    kind = row.draftKind;
    text = row.draftText;
  } else {
    // The owner's message: the approved template, or the opening text.
    kind = "template";
    text =
      target.channel === "whatsapp"
        ? renderTemplateBody(target.template.bodyText, parent.parameters)
        : (parent.openingText ?? "");
    // The opening message is always the owner's.
    if (windowOpen && row.attempts > 0) {
      const draft = await draftReply(row, parent, threadKey, agentId, ctx);
      if (draft.deferred) {
        await later(row, new Date(now.getTime() + SPEND_CAP_RETRY_MS));
        return "deferred";
      }
      // A failed draft falls back to the owner's message.
      if (draft.text) {
        kind = "text";
        text = draft.text;
      }
    }
    const needsApproval =
      parent.approval === "all" ||
      (parent.approval === "ai_drafts" && kind === "text");
    if (needsApproval) {
      await updateClaimed(row, {
        status: "awaiting_approval",
        draftKind: kind,
        draftText: text,
        draftApproved: false,
      });
      return "drafted";
    }
  }

  return target.channel === "whatsapp"
    ? sendFollowUp(row, parent, target.conn, target.template, kind, text, ctx)
    : sendInThread(row, parent, target.conversationId, text, ctx);
}

/** What the last other mission that wrote to the contact here asked for. */
async function earlierGoal(parent: MissionRow, contactId: string) {
  const [earlier] = await db
    .select({ goal: mission.goal })
    .from(missionContact)
    .innerJoin(mission, eq(mission.id, missionContact.missionId))
    .where(
      and(
        eq(missionContact.workspaceId, parent.workspaceId),
        eq(missionContact.contactId, contactId),
        gt(missionContact.attempts, 0),
        ne(mission.id, parent.id),
        sameMissionTarget(parent.channel, missionTargetId(parent)),
      ),
    )
    .orderBy(sql`${missionContact.lastSentAt} desc nulls last`)
    .limit(1);
  return earlier?.goal ?? null;
}

/** Whether a free-form message may go out (WhatsApp, Meta: 24h window). */
async function isWindowOpen(
  target: SendTarget,
  lastInboundAt: Date | null,
  at: Date,
  workspaceId: string,
): Promise<boolean> {
  if (target.channel === "whatsapp") {
    return isServiceWindowOpen(lastInboundAt, at);
  }
  if (target.channel === "telegram") return true;
  // Meta's own reading: its timestamp of the latest DM, or receipt if earlier.
  const state = await getMetaThreadState(
    db,
    workspaceId,
    target.conversationId,
    at,
  );
  return state?.windowOpen ?? false;
}

/**
 * The contact's threads on the mission's bot or Page in which they wrote, the
 * latest first; none when they never did (the bot or Page may not write
 * first).
 */
async function chatThreads(parent: MissionRow, contactId: string) {
  const prefix = threadPrefix(parent);
  return (
    db
      .select({ id: conversation.id, visitorId: conversation.visitorId })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, parent.workspaceId),
          eq(conversation.contactId, contactId),
          eq(conversation.channel, parent.channel),
          sql`left(${conversation.visitorId}, ${prefix.length}) = ${prefix}`,
          sql`exists (select 1 from ${message} where ${message.conversationId} = ${conversation.id} and ${message.senderType} = 'visitor')`,
        ),
      )
      // A merged-away thread only when nothing else is left (as ingest does).
      .orderBy(
        desc(sql`${conversation.mergedIntoId} is null`),
        desc(conversation.lastMessageAt),
        desc(conversation.id),
      )
  );
}

async function liveTemplate(parent: MissionRow, connectionId: string) {
  if (!parent.templateId) return null;
  const [template] = await db
    .select()
    .from(whatsappTemplate)
    .where(
      and(
        eq(whatsappTemplate.id, parent.templateId),
        eq(whatsappTemplate.workspaceId, parent.workspaceId),
        eq(whatsappTemplate.connectionId, connectionId),
      ),
    )
    .limit(1);
  if (
    !template ||
    template.status !== "approved" ||
    template.name !== parent.templateName ||
    template.languageCode !== parent.templateLanguage ||
    template.variableCount !== parent.parameters.length
  ) {
    return null;
  }
  return template;
}

const lastOf = (dates: (Date | null)[]) =>
  dates.reduce((a, b) => (a && b && a > b ? a : (b ?? a)), null);

/**
 * The latest customer message (of each chat, and of all) and the latest
 * message of any kind.
 */
async function threadActivity(parent: MissionRow, threadKeys: string[]) {
  const { workspaceId } = parent;
  const chats = await db
    .select({
      threadKey: conversation.visitorId,
      lastInboundAt:
        sql<Date | null>`max(${message.createdAt}) filter (where ${message.senderType} = 'visitor')`.mapWith(
          message.createdAt,
        ),
      lastMessageAt: max(message.createdAt),
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        inArray(conversation.visitorId, threadKeys),
        eq(conversation.channel, parent.channel),
        inArray(message.senderType, ["visitor", "agent", "human"]),
      ),
    )
    .groupBy(conversation.visitorId)
    .orderBy(conversation.visitorId);
  return {
    inboundAt: new Map(
      chats.flatMap((chat) =>
        chat.lastInboundAt ? [[chat.threadKey, chat.lastInboundAt]] : [],
      ),
    ),
    lastInboundAt: lastOf(chats.map((chat) => chat.lastInboundAt)),
    lastMessageAt: lastOf(chats.map((chat) => chat.lastMessageAt)),
  };
}

/** When a message was stored, as exact as a `Date` (and the read point) is. */
const receivedAt = sql`date_trunc('milliseconds', ${message.createdAt})`;

/** A customer's message that no judgment has read yet. */
interface Reply {
  id: string;
  threadKey: string;
  content: string;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}

/** The STOP or START a message is; a button or quick-reply tap never is one. */
const typedKeyword = (reply: Pick<Reply, "content" | "metadata">) =>
  reply.metadata?.type === "text" && typeof reply.metadata.choiceId !== "string"
    ? classifyOptKeyword(reply.content)
    : null;

/** Whether the customer sent `a` before `b`: by the provider's time first. */
const isBefore = (a: Reply, b: Reply) =>
  (consentTimeOf(a).getTime() - consentTimeOf(b).getTime() ||
    a.createdAt.getTime() - b.createdAt.getTime()) < 0;

/** The customer's messages after `since`. */
function repliesSince(
  parent: MissionRow,
  threadKeys: string[],
  since: Date | null,
  only?: SQL,
) {
  return db
    .select({
      id: message.id,
      threadKey: conversation.visitorId,
      content: message.content,
      metadata: message.metadata,
      createdAt: message.createdAt,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(conversation.workspaceId, parent.workspaceId),
        inArray(conversation.visitorId, threadKeys),
        eq(conversation.channel, parent.channel),
        eq(message.senderType, "visitor"),
        since ? sql`${receivedAt} > ${utc(since)}` : undefined,
        only,
      ),
    )
    .$dynamic();
}

/** The last STOP or START the customer typed here, if any. */
async function lastKeyword(parent: MissionRow, threadKeys: string[]) {
  const short = await repliesSince(
    parent,
    threadKeys,
    null,
    sql`${message.metadata} ->> 'type' = 'text' and char_length(${message.content}) <= 40`,
  )
    .orderBy(desc(message.createdAt), desc(message.id))
    .limit(KEYWORD_LOOKBACK);
  return short
    .filter((reply) => typedKeyword(reply))
    .reduce<Reply | null>((a, b) => (a && isBefore(b, a) ? a : b), null);
}

/** Replies of one chat that one model call reads. */
interface ReplyPart {
  threadKey: string;
  replies: Reply[];
  /** Sent before the customer's last START: it undid a stop request here. */
  isUndone: boolean;
  /** The next reply, which another call reads. */
  until: Date | null;
}

/**
 * The oldest unread replies, in parts that each fit one model call, and up to
 * where they reach. What is left waits for the next pass, and so does the
 * mission.
 */
async function nextParts(
  parent: MissionRow,
  threadKeys: string[],
  since: Date | null,
  start: Reply | null,
): Promise<{ parts: ReplyPart[]; readUntil: Date | null; isAll: boolean }> {
  const replies = await repliesSince(parent, threadKeys, since)
    .orderBy(asc(message.createdAt), asc(message.id))
    .limit(MAX_PARTS * PART_REPLIES + 1);
  const parts: ReplyPart[] = [];
  const openParts = new Map<string, ReplyPart>();
  let left: Reply | null = null;
  for (const reply of replies) {
    const isUndone = start !== null && isBefore(reply, start);
    const open = openParts.get(reply.threadKey);
    if (
      open?.isUndone === isUndone &&
      open.replies.length < PART_REPLIES &&
      lengthOf([...open.replies, reply]) <= PART_CHARS
    ) {
      open.replies.push(reply);
      continue;
    }
    // Replies of one instant go together: the next pass starts after it.
    if (parts.length >= MAX_PARTS && reply.createdAt > replies[0]!.createdAt) {
      left = reply;
      break;
    }
    if (open) open.until = reply.createdAt;
    const part: ReplyPart = {
      threadKey: reply.threadKey,
      replies: [reply],
      isUndone,
      until: null,
    };
    parts.push(part);
    openParts.set(reply.threadKey, part);
  }
  const last = replies.at(-1)?.createdAt ?? null;
  if (!left) return { parts, readUntil: last, isAll: true };
  for (const part of parts) part.until ??= left.createdAt;
  return {
    parts,
    readUntil: new Date(left.createdAt.getTime() - 1),
    isAll: false,
  };
}

/** The latest replies after `since` that fit one model call. */
async function latestPart(
  parent: MissionRow,
  threadKeys: string[],
  since: Date,
  start: Reply | null,
): Promise<ReplyPart | null> {
  const [last, ...before] = await repliesSince(parent, threadKeys, since)
    .orderBy(desc(message.createdAt), desc(message.id))
    .limit(PART_REPLIES);
  if (!last) return null;
  const isUndone = start !== null && isBefore(last, start);
  const replies = [last];
  for (const reply of before) {
    if (reply.threadKey !== last.threadKey) continue;
    if (
      (start !== null && isBefore(reply, start)) !== isUndone ||
      lengthOf([...replies, reply]) > PART_CHARS
    ) {
      break;
    }
    replies.unshift(reply);
  }
  return { threadKey: last.threadKey, replies, isUndone, until: null };
}

/**
 * A part of the customer's replies with what was said around them, as far as
 * it fits. After a START nothing the customer said before it: it undid a stop
 * request there.
 */
async function partTranscript(
  parent: MissionRow,
  part: ReplyPart,
  start: Reply | null,
): Promise<TranscriptLine[]> {
  const rows = await db
    .select({
      id: message.id,
      threadKey: conversation.visitorId,
      senderType: message.senderType,
      content: message.content,
      metadata: message.metadata,
      createdAt: message.createdAt,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(conversation.workspaceId, parent.workspaceId),
        eq(conversation.visitorId, part.threadKey),
        eq(conversation.channel, parent.channel),
        inArray(message.senderType, ["visitor", "agent", "human"]),
        part.until ? sql`${receivedAt} < ${utc(part.until)}` : undefined,
      ),
    )
    .orderBy(desc(message.createdAt), desc(message.id))
    .limit(TRANSCRIPT_MESSAGES);
  const own = new Set(part.replies.map((reply) => reply.id));
  const lines = part.replies.map((reply) => ({
    ...reply,
    senderType: "visitor" as (typeof rows)[number]["senderType"],
  }));
  let room = MISSION_TRANSCRIPT_MAX_CHARS - lengthOf(part.replies);
  for (const row of rows) {
    if (own.has(row.id)) continue;
    if (lines.length >= TRANSCRIPT_MESSAGES || room <= LINE_CHARS) break;
    if (
      start &&
      !part.isUndone &&
      row.senderType === "visitor" &&
      isBefore(row, start)
    ) {
      continue;
    }
    lines.push({ ...row, content: row.content.slice(-(room - LINE_CHARS)) });
    room -= lengthOf([row]);
  }
  return toTranscript(
    lines.sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1),
    ),
  );
}

const toTranscript = (
  rows: { senderType: string; content: string }[],
): TranscriptLine[] =>
  rows.flatMap((line): TranscriptLine[] =>
    line.senderType === "visitor" ||
    line.senderType === "agent" ||
    line.senderType === "human"
      ? [{ role: line.senderType, content: line.content }]
      : [],
  );

/** What these messages take in a transcript. */
const lengthOf = (rows: { content: string }[]) =>
  rows.reduce((sum, row) => sum + row.content.length + LINE_CHARS, 0);

/** The latest messages of the thread, to answer in a draft. */
async function loadTranscript(
  parent: MissionRow,
  threadKey: string,
): Promise<TranscriptLine[]> {
  const { workspaceId } = parent;
  const rows = await db
    .select({ senderType: message.senderType, content: message.content })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.visitorId, threadKey),
        eq(conversation.channel, parent.channel),
        inArray(message.senderType, ["visitor", "agent", "human"]),
      ),
    )
    .orderBy(sql`${message.createdAt} desc`, sql`${message.id} desc`)
    .limit(TRANSCRIPT_MESSAGES);
  return toTranscript(rows.reverse());
}

async function meter(
  parent: MissionRow,
  agentId: string | null,
  ctx: PassContext,
  status: "completed" | "aborted" | "errored",
  usage: MissionAiUsage,
) {
  if (usage.promptTokens <= 0 && usage.completionTokens <= 0) return;
  try {
    await db.insert(aiCostEvent).values({
      workspaceId: parent.workspaceId,
      agentId,
      model: ctx.modelName,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      estimatedCostUsd: calculateModelCostUsd(
        ctx.modelName,
        usage.promptTokens,
        usage.completionTokens,
      ).toFixed(6),
      status,
    });
  } catch (error) {
    logger.error(
      { errorName: error instanceof Error ? error.name : "Error" },
      "Recording mission model usage failed",
    );
  }
}

/**
 * The model's verdict on a part of the replies. It is read before the call: a
 * message arriving during it is judged on a later pass.
 */
async function judgeReply(
  row: ContactRow,
  parent: MissionRow,
  part: ReplyPart,
  start: Reply | null,
  agentId: string | null,
  ctx: PassContext,
): Promise<{
  verdict: MissionJudgment | "deferred" | "failed";
  /** The latest of them. */
  reply: Reply;
}> {
  const reply = part.replies.reduce((a, b) => (isBefore(b, a) ? a : b));
  const spend = await checkWorkspaceSpendCap(row.workspaceId, ctx.now);
  if (!spend.allowed) return { verdict: "deferred", reply };
  const transcript = await partTranscript(parent, part, start);
  const result = await judgeMissionGoal({
    model: ctx.model(),
    goal: parent.goal,
    transcript,
  });
  await meter(
    parent,
    agentId,
    ctx,
    result.ok ? "completed" : result.status,
    result.usage,
  );
  const verdict = result.ok ? result.judgment : "failed";
  // A typed START (or STOP) is the customer's own word on consent: the model
  // never overrides it with a stop request from before it.
  return {
    verdict:
      verdict === "opt_out" && (part.isUndone || typedKeyword(reply))
        ? "open"
        : verdict,
    reply,
  };
}

type Verdict = Awaited<ReturnType<typeof judgeReply>>;

/**
 * What the replies of one contact say together: a no in any part holds, and
 * a part that could not be judged (it may hold one) is tried again first.
 */
const VERDICTS: readonly Verdict["verdict"][] = [
  "opt_out",
  "declined",
  "failed",
  "deferred",
  "reached",
  "open",
];

const sentAt = ({ reply }: Verdict) => consentTimeOf(reply).getTime();

/** Of equal ones the latest: a START between two stop requests is undone. */
const strongest = (verdicts: Verdict[]): Verdict =>
  verdicts.reduce((a, b) => {
    const rank = VERDICTS.indexOf(b.verdict) - VERDICTS.indexOf(a.verdict);
    return rank < 0 || (rank === 0 && sentAt(b) > sentAt(a)) ? b : a;
  });

/**
 * Taken by a send before its mission row, as a merge and an erase lock the
 * contact before its mission rows and chats; on WhatsApp after the send lock,
 * which a campaign holds while it writes to its contacts. The claim's guard then sees what they changed.
 */
const lockContact = (tx: AuditTx, row: ContactRow) =>
  tx
    .select({ id: contact.id })
    .from(contact)
    .where(
      and(
        eq(contact.id, row.contactId),
        eq(contact.workspaceId, row.workspaceId),
      ),
    )
    .for("key share");

/** A model-written follow-up; no text when the call fails (template then). */
async function draftReply(
  row: ContactRow,
  parent: MissionRow,
  threadKey: string,
  agentId: string | null,
  ctx: PassContext,
): Promise<{ deferred: boolean; text: string | null }> {
  const spend = await checkWorkspaceSpendCap(row.workspaceId, ctx.now);
  if (!spend.allowed) return { deferred: true, text: null };
  const result = await draftMissionFollowUp({
    model: ctx.model(),
    goal: parent.goal,
    transcript: await loadTranscript(parent, threadKey),
    attempt: row.attempts + 1,
    maxAttempts: parent.maxAttempts,
  });
  await meter(
    parent,
    agentId,
    ctx,
    result.ok ? "completed" : result.status,
    result.usage,
  );
  return { deferred: false, text: result.ok ? result.text : null };
}

/**
 * Stores the message in the contact's thread, queues it in the outbox's
 * bulk lane and advances the contact, in one transaction guarded by the
 * attempt counter read at claim time.
 */
async function sendFollowUp(
  row: ContactRow,
  parent: MissionRow,
  conn: LiveConnection,
  template: typeof whatsappTemplate.$inferSelect,
  kind: "template" | "text",
  text: string,
  ctx: PassContext,
): Promise<ContactOutcome> {
  // Model calls may have taken a while: quiet hours on the current clock.
  const now = ctx.clock();
  const sendAt = nextSendTime(now, {
    start: parent.quietStart,
    end: parent.quietEnd,
    timeZone: parent.timezone,
  });
  if (sendAt > now) {
    await later(row, sendAt);
    return "waiting";
  }
  const refusal: { code: string | null } = { code: null };
  try {
    return await db.transaction(async (tx) => {
      // The number's throttle and Meta's messaging limit, shared with
      // campaigns and counted exactly under the workspace's send lock.
      await lockWhatsAppSends(tx, parent.workspaceId, { wait: true });
      await lockContact(tx, row);
      const allowance = await whatsAppSendAllowance(
        tx,
        {
          workspaceId: parent.workspaceId,
          connectionId: conn.id,
          messagingLimit: conn.messagingLimit,
          now,
        },
        ctx.limits,
      );
      if (allowance.count <= 0) {
        refusal.code = allowance.limitedBy;
        tx.rollback();
      }
      const advanced = await updateClaimed(
        row,
        {
          attempts: row.attempts + 1,
          lastSentAt: now,
          draftKind: null,
          draftText: null,
          draftApproved: false,
          nextActionAt: new Date(
            now.getTime() + parent.followUpAfterHours * HOUR_MS,
          ),
        },
        tx,
      );
      if (!advanced) return "waiting" as const;
      const thread = await findOrCreateWhatsAppThread(tx, conn, row.contactId, {
        newStatus: "closed",
      });
      const [saved] = await tx
        .insert(message)
        .values({
          conversationId: thread.id,
          senderType: "agent",
          content: text,
          deliveryStatus: "pending",
          metadata: {
            ...(kind === "template"
              ? {
                  whatsappTemplate: {
                    templateId: template.id,
                    name: template.name,
                    languageCode: template.languageCode,
                    category: template.category,
                    parameters: parent.parameters,
                  },
                }
              : {}),
            missionId: parent.id,
            missionAttempt: row.attempts + 1,
            // The outbox drops it rather than send it late.
            missionSendBy: new Date(
              now.getTime() + MISSION_SEND_BY_MS,
            ).toISOString(),
          },
          createdAt: sql`clock_timestamp()`,
        })
        .returning({ id: message.id });
      if (!saved) throw new Error("Failed to store the mission message");
      await tx
        .update(conversation)
        .set({ lastMessageAt: sql`clock_timestamp()` })
        .where(
          and(
            eq(conversation.id, thread.id),
            eq(conversation.workspaceId, parent.workspaceId),
          ),
        );
      const queued = await sendWhatsAppMessage(tx, {
        workspaceId: parent.workspaceId,
        messageId: saved.id,
        bulk: true,
      });
      // Refused by the outbox's rules: undo the whole send.
      if (!queued.queued) {
        refusal.code = queued.code;
        tx.rollback();
      }
      await tx
        .update(missionContact)
        .set({ lastMessageId: saved.id, conversationId: thread.id })
        .where(eq(missionContact.id, row.id));
      return "sent" as const;
    });
  } catch (error) {
    if (refusal.code === null) throw error;
    if (refusal.code === "contact_opted_out") {
      return finish(row, now, "opted_out", "contact_opted_out");
    }
    // The number is full for now: try again shortly, nothing changed.
    if (refusal.code === "throttled" || refusal.code === "messaging_limit") {
      await later(row, new Date(now.getTime() + THROTTLE_RETRY_MS));
      return "waiting";
    }
    // Outside the 24h window: the next pass sends the template instead.
    await updateClaimed(row, {
      draftKind: null,
      draftText: null,
      draftApproved: false,
      nextActionAt: now,
    });
    return "waiting";
  }
}

/**
 * Telegram, Messenger, Instagram: stores the message `pending` in the
 * chat's thread, where that channel's outbox pushes it (re-checking the
 * send-time rules), and advances the contact, in one transaction guarded by
 * the attempt counter read at claim time.
 */
async function sendInThread(
  row: ContactRow,
  parent: MissionRow,
  conversationId: string,
  text: string,
  ctx: PassContext,
): Promise<ContactOutcome> {
  // Model calls may have taken a while: quiet hours on the current clock.
  const now = ctx.clock();
  const sendAt = nextSendTime(now, {
    start: parent.quietStart,
    end: parent.quietEnd,
    timeZone: parent.timezone,
  });
  if (sendAt > now) {
    await later(row, sendAt);
    return "waiting";
  }
  return db.transaction(async (tx) => {
    await lockContact(tx, row);
    const advanced = await updateClaimed(
      row,
      {
        attempts: row.attempts + 1,
        lastSentAt: now,
        draftKind: null,
        draftText: null,
        draftApproved: false,
        nextActionAt: new Date(
          now.getTime() + parent.followUpAfterHours * HOUR_MS,
        ),
      },
      tx,
    );
    if (!advanced) return "waiting" as const;
    const [saved] = await tx
      .insert(message)
      .values({
        conversationId,
        senderType: "agent",
        content: text,
        deliveryStatus: "pending",
        metadata: {
          missionId: parent.id,
          missionAttempt: row.attempts + 1,
          // The outbox drops it rather than send it late.
          missionSendBy: new Date(
            now.getTime() + MISSION_SEND_BY_MS,
          ).toISOString(),
        },
        createdAt: sql`clock_timestamp()`,
      })
      .returning({ id: message.id });
    if (!saved) throw new Error("Failed to store the mission message");
    // A reply lands in this thread while the mission is open.
    await tx
      .update(conversation)
      .set({ lastMessageAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(conversation.id, conversationId),
          eq(conversation.workspaceId, parent.workspaceId),
        ),
      );
    await tx
      .update(missionContact)
      .set({ lastMessageId: saved.id, conversationId })
      .where(eq(missionContact.id, row.id));
    return "sent" as const;
  });
}
