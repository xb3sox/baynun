/**
 * Call minutes against the plan (issue #526). A call bills whole minutes,
 * rounded up, from answer to hang-up. A call in progress counts the minutes
 * it reserved when answered (`allowedMinutes`), so concurrent calls share
 * one budget and a call never closed cannot hold more than its reservation.
 * An outbound call (#530) reserves when it is placed, so it counts while
 * `ringing` too.
 */
import { and, eq, gte, lt, sql } from "@workspace/db";
import { voiceCall } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { resolveWorkspaceEntitlements } from "../billing/entitlements";

import type { AuditTx } from "../audit/service";

type Executor = AuditTx | typeof db;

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
  const [row] = await executor
    .select({
      minutes: sql<number>`COALESCE(SUM(
        CASE WHEN ${voiceCall.status} IN ('in_progress', 'ringing')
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
