/**
 * Call minutes against the plan (issue #526). A call bills whole minutes,
 * rounded up, from answer to hang-up. A call in progress counts the minutes
 * it reserved when answered (`allowedMinutes`), so concurrent calls share
 * one budget and a call never closed cannot hold more than its reservation.
 * An outbound call (#530) reserves when it is placed, so it counts while
 * `ringing` too.
 */
import { and, eq, gte, inArray, lt, not, sql } from "@workspace/db";
import { voiceCall } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { resolveWorkspaceEntitlements } from "../billing/entitlements";

import type { AuditTx } from "../audit/service";

type Executor = AuditTx | typeof db;

/** Telephony-free route marker on `voice_call` rows from the widget (#755). */
export const WEB_CALL_PROVIDER = "web";

/**
 * A web call with no turn for this long was abandoned (tab closed, beacon
 * lost): it bills to its last turn plus `WEB_CALL_TAIL_MS`. The widget ends
 * an idle call well before this (about a minute of silence).
 */
export const WEB_CALL_STALE_MS = 5 * 60_000;

/** Reply playback and listening after a web call's last turn, billed too. */
export const WEB_CALL_TAIL_MS = 60_000;

/** Whole minutes a call of `durationSeconds` bills (any started minute). */
export function billedVoiceMinutes(durationSeconds: number): number {
  return durationSeconds > 0 ? Math.ceil(durationSeconds / 60) : 0;
}

function utcMonthBounds(now: Date): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

/** Call minutes the workspace used this UTC month (live calls included). */
export async function countMonthlyVoiceMinutes(
  workspaceId: string,
  now: Date = new Date(),
  executor: Executor = db,
): Promise<number> {
  const { start, end } = utcMonthBounds(now);
  const staleBefore = new Date(now.getTime() - WEB_CALL_STALE_MS);
  const [row] = await executor
    .select({
      minutes: sql<number>`COALESCE(SUM(
        CASE
          -- An abandoned web call (#755) holds only what it used: to its
          -- last turn plus the tail, until a later turn closes it.
          WHEN ${voiceCall.status} = 'in_progress'
            AND ${voiceCall.provider} = ${WEB_CALL_PROVIDER}
            AND ${lt(voiceCall.updatedAt, staleBefore)}
          THEN LEAST(
            ${voiceCall.allowedMinutes},
            CEIL(EXTRACT(EPOCH FROM (${voiceCall.updatedAt} - COALESCE(${voiceCall.answeredAt}, ${voiceCall.startedAt}))) / 60.0)::int
              + ${WEB_CALL_TAIL_MS / 60_000}
          )
          -- A placed outbound call (#530) reserves while it rings too.
          WHEN ${voiceCall.status} IN ('in_progress', 'ringing')
            THEN ${voiceCall.allowedMinutes}
          ELSE ${voiceCall.billedMinutes}
        END
      ), 0)::int`,
    })
    .from(voiceCall)
    .where(
      and(
        eq(voiceCall.workspaceId, workspaceId),
        gte(voiceCall.startedAt, start),
        lt(voiceCall.startedAt, end),
      ),
    );
  return row?.minutes ?? 0;
}

/**
 * Whether a call that started after `liveSince` still holds a reservation the
 * meter counts in full, so its unused minutes may come back (#903). An
 * abandoned web call holds only what it used, so it never counts here.
 */
export async function hasLiveVoiceReservation(
  workspaceId: string,
  liveSince: Date,
  now: Date = new Date(),
  executor: Executor = db,
): Promise<boolean> {
  const { start, end } = utcMonthBounds(now);
  const staleBefore = new Date(now.getTime() - WEB_CALL_STALE_MS);
  const [live] = await executor
    .select({ id: voiceCall.id })
    .from(voiceCall)
    .where(
      and(
        eq(voiceCall.workspaceId, workspaceId),
        gte(voiceCall.startedAt, start),
        lt(voiceCall.startedAt, end),
        gte(voiceCall.startedAt, liveSince),
        inArray(voiceCall.status, ["ringing", "in_progress"]),
        not(
          and(
            eq(voiceCall.status, "in_progress"),
            eq(voiceCall.provider, WEB_CALL_PROVIDER),
            lt(voiceCall.updatedAt, staleBefore),
          )!,
        ),
      ),
    )
    .limit(1);
  return !!live;
}

export interface VoiceMinuteQuota {
  used: number;
  limit: number;
  remaining: number;
}

/** The plan's monthly call minutes and what is used. */
export async function getVoiceMinuteQuota(
  workspaceId: string,
  now: Date = new Date(),
  executor: Executor = db,
): Promise<VoiceMinuteQuota> {
  const [{ limits }, used] = await Promise.all([
    resolveWorkspaceEntitlements(workspaceId, now),
    countMonthlyVoiceMinutes(workspaceId, now, executor),
  ]);
  const limit = limits.maxMonthlyVoiceMinutes;
  return { used, limit, remaining: Math.max(0, limit - used) };
}
