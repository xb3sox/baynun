/**
 * Staff and team performance (issue #519) for a range of whole days in the
 * workspace's time zone, per workspace member and per team:
 *
 * - conversations handled: distinct conversations the member replied to in
 *   the range (for a team: those in its queue that any member replied to);
 * - first-response time: from a handoff to a person (escalation or takeover;
 *   the conversation's start for older rows without one) to the first staff
 *   reply after it, counted when that reply is in the range, for whoever
 *   sent it. A return to the AI (resume or reopen) ends the wait, so the
 *   next handoff is timed afresh and gets its own first reply;
 * - resolution time: from the episode's start (the conversation's start, or
 *   the reopen before) to each resolve in the range, for who resolved it;
 * - CSAT: ratings given in the range, for the conversation's assignee.
 *
 * A team counts the conversations in its queue (their current team). A
 * staff reply is a `human` message sent by a user; automatic appointment
 * notices and WhatsApp campaign messages (#531) are not replies. Handoffs, resolves and reopens are the `system`
 * messages the state machine writes with them, so every time comes from the
 * database clock. Playground conversations never count. Every query is
 * scoped by the workspace id from the route.
 */
import { asc, eq, sql } from "@workspace/db";
import { member, organization, team, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException, resolveTimeZone } from "@workspace/shared/utils";

import { REOPEN_SYSTEM_MESSAGES, SYSTEM_MESSAGES } from "../escalation/handoff";

/** Days shown when no range is given, ending today. */
export const PERFORMANCE_DEFAULT_DAYS = 30;
/** Longest range one read covers. */
export const PERFORMANCE_MAX_DAYS = 366;

const DAY_MS = 24 * 60 * 60 * 1000;

/** `YYYY-MM-DD` of the calendar day `instant` falls on in `timeZone`. */
export function zonedDay(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Milliseconds `timeZone`'s wall clock is ahead of UTC at `instant`. */
function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(instant));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const wall = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return wall - Math.floor(instant / 1000) * 1000;
}

/** The instant `day` (`YYYY-MM-DD`) starts in `timeZone`. */
export function zonedDayStart(day: string, timeZone: string): Date {
  const wall = Date.parse(`${day}T00:00:00.000Z`);
  const guess = wall - zoneOffsetMs(wall, timeZone);
  // A daylight-saving change between the guess and the answer moves the
  // offset; taking it at the guess settles it.
  return new Date(wall - zoneOffsetMs(guess, timeZone));
}

const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);

export interface PerformanceRange {
  /** First day, `YYYY-MM-DD` in `timeZone`. */
  from: string;
  /** Last day (inclusive). */
  to: string;
  timeZone: string;
  /** [start, end): the instants the first day starts and the last ends. */
  start: Date;
  end: Date;
}

/**
 * The days `from`..`to` in `timeZone`. `to` defaults to today there and
 * `from` to the 30 days ending on `to`; a reversed range, or one longer
 * than a year, is a 422.
 */
export function performanceRange(
  input: { from?: string; to?: string },
  timeZone: string,
  now: Date = new Date(),
): PerformanceRange {
  const to = input.to ?? zonedDay(now, timeZone);
  const from = input.from ?? addDays(to, -(PERFORMANCE_DEFAULT_DAYS - 1));
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  if (!(days >= 1 && days <= PERFORMANCE_MAX_DAYS)) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "overview.invalid_range",
      message: `Pick a range of 1 to ${PERFORMANCE_MAX_DAYS} days, the first day before the last`,
    });
  }
  return {
    from,
    to,
    timeZone,
    start: zonedDayStart(from, timeZone),
    end: zonedDayStart(addDays(to, 1), timeZone),
  };
}

/** A `timestamp` (UTC wall time, as every message time is stored) bound. */
const bound = (instant: Date) =>
  sql`(${instant.toISOString()}::timestamptz at time zone 'UTC')`;

const textList = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );

/** A staff reply: a user's `human` message, not an automatic notice. */
const STAFF_REPLY = sql`m.sender_type = 'human'
  and m.sender_ref is not null
  and (m.metadata -> 'appointmentNotice') is null
  and (m.metadata -> 'campaignId') is null`;

const HANDOFF_TEXTS = textList([
  SYSTEM_MESSAGES.escalate,
  SYSTEM_MESSAGES.external_escalate,
  SYSTEM_MESSAGES.takeover,
]);
const REOPEN_TEXTS = textList(REOPEN_SYSTEM_MESSAGES);
/** The AI answers again: a handoff before this is no longer waiting. */
const BACK_TO_AI_TEXTS = textList([
  SYSTEM_MESSAGES.resume_ai,
  ...REOPEN_SYSTEM_MESSAGES,
]);

/**
 * One row per staff member and one per team (`grouping sets`): which one,
 * and its id. Assumes the input names its columns `user_id` and `team_id`.
 */
const GROUPED = sql`case when grouping(user_id) = 0 then 'staff' else 'team' end as kind,
  coalesce(user_id, team_id) as key`;
const BY_STAFF_AND_TEAM = sql`group by grouping sets ((user_id), (team_id))`;

/** Count, mean and median of `seconds` (clamped at zero). */
const TIMING = sql`count(*)::int as count,
  avg(greatest(seconds, 0))::float8 as average,
  (percentile_cont(0.5) within group (order by greatest(seconds, 0)))::float8 as median`;

type Kind = "staff" | "team";
// Row shapes for `db.execute` (which wants an index signature).
type CountRow = { kind: Kind; key: string | null; count: number };
type TimingRow = CountRow & { average: number | null; median: number | null };
type CsatRow = { kind: Kind; key: string | null; up: number; down: number };

function handledQuery(workspaceId: string, range: PerformanceRange) {
  return sql`
    with replies as (
      select distinct m.conversation_id, m.sender_ref as user_id, c.team_id
      from message m
      join conversation c on c.id = m.conversation_id
      where c.workspace_id = ${workspaceId}
        and c.channel <> 'playground'
        and ${STAFF_REPLY}
        and m.created_at >= ${bound(range.start)}
        and m.created_at < ${bound(range.end)}
    )
    select ${GROUPED}, count(distinct conversation_id)::int as count
    from replies
    ${BY_STAFF_AND_TEAM}`;
}

function firstResponseQuery(workspaceId: string, range: PerformanceRange) {
  return sql`
    with replies as (
      select m.id, m.conversation_id, m.sender_ref as user_id,
        m.created_at as at, c.team_id,
        coalesce(
          (select max(b.created_at) from message b
            where b.conversation_id = m.conversation_id
              and b.sender_type = 'system'
              and b.content in (${BACK_TO_AI_TEXTS})
              and b.created_at < m.created_at),
          c.created_at) as since
      from message m
      join conversation c on c.id = m.conversation_id
      where c.workspace_id = ${workspaceId}
        and c.channel <> 'playground'
        and ${STAFF_REPLY}
        and m.created_at >= ${bound(range.start)}
        and m.created_at < ${bound(range.end)}
    ),
    timed as (
      select r.user_id, r.team_id,
        extract(epoch from r.at - coalesce(
          (select min(h.created_at) from message h
            where h.conversation_id = r.conversation_id
              and h.sender_type = 'system'
              and h.content in (${HANDOFF_TEXTS})
              and h.created_at >= r.since
              and h.created_at <= r.at),
          r.since))::float8 as seconds
      from replies r
      where not exists (
        select 1 from message m
        where m.conversation_id = r.conversation_id
          and ${STAFF_REPLY}
          and m.created_at >= r.since
          and (m.created_at, m.id) < (r.at, r.id))
    )
    select ${GROUPED}, ${TIMING}
    from timed
    ${BY_STAFF_AND_TEAM}`;
}

function resolutionQuery(workspaceId: string, range: PerformanceRange) {
  return sql`
    with resolves as (
      select m.conversation_id, m.created_at as at, c.team_id,
        coalesce(m.sender_ref, c.assigned_user_id) as user_id,
        c.created_at as started_at
      from message m
      join conversation c on c.id = m.conversation_id
      where c.workspace_id = ${workspaceId}
        and c.channel <> 'playground'
        and m.sender_type = 'system'
        and m.content = ${SYSTEM_MESSAGES.close}
        and m.created_at >= ${bound(range.start)}
        and m.created_at < ${bound(range.end)}
    ),
    timed as (
      select r.user_id, r.team_id,
        extract(epoch from r.at - coalesce(
          (select max(o.created_at) from message o
            where o.conversation_id = r.conversation_id
              and o.sender_type = 'system'
              and o.content in (${REOPEN_TEXTS})
              and o.created_at < r.at),
          r.started_at))::float8 as seconds
      from resolves r
    )
    select ${GROUPED}, ${TIMING}
    from timed
    ${BY_STAFF_AND_TEAM}`;
}

function csatQuery(workspaceId: string, range: PerformanceRange) {
  return sql`
    with rated as (
      select assigned_user_id as user_id, team_id, csat_rating
      from conversation
      where workspace_id = ${workspaceId}
        and channel <> 'playground'
        and csat_rating is not null
        and csat_at >= ${bound(range.start)}
        and csat_at < ${bound(range.end)}
    )
    select ${GROUPED},
      (count(*) filter (where csat_rating = 'up'))::int as up,
      (count(*) filter (where csat_rating = 'down'))::int as down
    from rated
    ${BY_STAFF_AND_TEAM}`;
}

const byKey = <T extends { kind: Kind; key: string | null }>(rows: T[]) =>
  new Map(
    rows
      .filter((row) => row.key !== null)
      .map((row) => [`${row.kind}:${row.key}`, row]),
  );

function timing(row: TimingRow | undefined) {
  return {
    count: row?.count ?? 0,
    averageSeconds: row?.average == null ? null : Math.round(row.average),
    medianSeconds: row?.median == null ? null : Math.round(row.median),
  };
}

/**
 * The report: every member of the workspace (oldest first) and every team
 * (by name), each with its numbers for the range, zero when idle.
 */
export async function getStaffPerformance(
  workspaceId: string,
  query: { from?: string; to?: string },
  now: Date = new Date(),
) {
  const [workspace] = await db
    .select({ timeZone: organization.timeZone })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  const range = performanceRange(
    query,
    resolveTimeZone(workspace?.timeZone),
    now,
  );

  const [staff, teams, handled, firstResponses, resolutions, csat] =
    await Promise.all([
      db
        .select({ id: user.id, name: user.name })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(eq(member.organizationId, workspaceId))
        .orderBy(asc(member.createdAt), asc(member.id)),
      db
        .select({ id: team.id, name: team.name })
        .from(team)
        .where(eq(team.organizationId, workspaceId))
        .orderBy(asc(team.name), asc(team.id)),
      db.execute<CountRow>(handledQuery(workspaceId, range)),
      db.execute<TimingRow>(firstResponseQuery(workspaceId, range)),
      db.execute<TimingRow>(resolutionQuery(workspaceId, range)),
      db.execute<CsatRow>(csatQuery(workspaceId, range)),
    ]);

  const handledBy = byKey([...handled]);
  const firstResponseBy = byKey([...firstResponses]);
  const resolutionBy = byKey([...resolutions]);
  const csatBy = byKey([...csat]);
  const numbers = (kind: Kind, id: string) => {
    const key = `${kind}:${id}`;
    const rating = csatBy.get(key);
    return {
      conversations: handledBy.get(key)?.count ?? 0,
      firstResponse: timing(firstResponseBy.get(key)),
      resolution: timing(resolutionBy.get(key)),
      csat: { up: rating?.up ?? 0, down: rating?.down ?? 0 },
    };
  };

  return {
    range,
    staff: staff.map((row) => ({ ...row, ...numbers("staff", row.id) })),
    teams: teams.map((row) => ({ ...row, ...numbers("team", row.id) })),
  };
}

export type StaffPerformance = Awaited<ReturnType<typeof getStaffPerformance>>;
