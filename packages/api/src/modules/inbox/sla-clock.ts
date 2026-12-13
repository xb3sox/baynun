/**
 * SLA clock (issue #521): pure business-hours math and target states, no db
 * and no `Date.now()` (every function takes the instant it judges), so it is
 * unit tested on a fake clock.
 *
 * Business hours are the agent's own (`agent.business_hours`, the schedule
 * the AI's out-of-hours gate uses), in its time zone, falling back to the
 * workspace zone. A policy that ignores business hours, or an agent without
 * them, counts around the clock.
 */
import { resolveTimeZone } from "@workspace/shared/utils";

import type { AgentBusinessHours } from "@workspace/db/schema";

export const SLA_TARGETS = [
  "first_response",
  "next_response",
  "resolution",
] as const;
export type SlaTarget = (typeof SLA_TARGETS)[number];

/** The near-breach alert fires once this share of a target's time is used. */
export const NEAR_BREACH_RATIO = 0.8;

/** Scan limit for a deadline (about ten years of local days). */
const MAX_SCAN_DAYS = 3700;
const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;

type Window = readonly [start: number, end: number];

export interface SlaCalendar {
  timeZone: string;
  /**
   * Open windows per weekday (0 = Sunday), in minutes from local midnight,
   * sorted and merged; null: the clock runs around the clock.
   */
  week: ReadonlyArray<readonly Window[]> | null;
}

export interface SlaTargets {
  firstResponseMinutes: number | null;
  nextResponseMinutes: number | null;
  resolutionMinutes: number | null;
}

/** One deadline: a first response, one next-response wait, or resolution. */
export interface SlaInstance {
  target: SlaTarget;
  startedAt: Date;
  dueAt: Date | null;
  nearAt: Date | null;
  /** The staff reply (or the end of the cycle, for resolution). */
  completedAt: Date | null;
  /** The cycle ended before this target completed. */
  stoppedAt: Date | null;
}

export type SlaState = "running" | "at_risk" | "breached" | "met" | "cancelled";

export interface SlaSummary {
  target: SlaTarget;
  state: "running" | "at_risk" | "breached";
  dueAt: Date | null;
  /** Business time left until the deadline; negative once overdue. */
  remainingMs: number | null;
  /** Outside business hours: the clock is stopped. */
  paused: boolean;
}

// ---------------------------------------------------------------------------
// Calendar
// ---------------------------------------------------------------------------

function parseHHMM(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h === 24 && m === 0) return DAY_MINUTES;
  if (h > 23 || m > 59) return null;
  return h * 60 + m;
}

/**
 * The calendar a policy counts in. Windows follow the out-of-hours gate's
 * rules (open bound inclusive, close exclusive, `24:00` ends the day, a
 * window that does not open before it closes is ignored). A schedule with no
 * usable window counts around the clock, so it cannot stop a clock forever.
 */
export function slaCalendar(
  hours: AgentBusinessHours | null | undefined,
  options: { businessHoursOnly: boolean; fallbackTimeZone: string },
): SlaCalendar {
  const timeZone = resolveTimeZone(hours?.timezone, options.fallbackTimeZone);
  if (!options.businessHoursOnly || !hours?.enabled) {
    return { timeZone, week: null };
  }
  const week: Window[][] = Array.from({ length: 7 }, () => []);
  for (const slot of hours.schedule) {
    const start = parseHHMM(slot.startTime);
    const end = parseHHMM(slot.endTime);
    const day = week[slot.dayOfWeek];
    if (!day || start === null || end === null || start >= end) continue;
    day.push([start, end]);
  }
  const merged = week.map((day) =>
    day
      .sort((a, b) => a[0] - b[0])
      .reduce<Window[]>((out, window) => {
        const last = out.at(-1);
        if (last && window[0] <= last[1]) {
          out[out.length - 1] = [last[0], Math.max(last[1], window[1])];
        } else {
          out.push(window);
        }
        return out;
      }, []),
  );
  if (merged.every((day) => day.length === 0)) return { timeZone, week: null };
  return { timeZone, week: merged };
}

// ---------------------------------------------------------------------------
// Time zone conversion (Intl only; Temporal-style "compatible" rules)
// ---------------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, found);
  }
  return found;
}

interface LocalDate {
  year: number;
  month: number;
  day: number;
}

function localParts(ms: number, timeZone: string) {
  const parts: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year ?? 1970,
    month: parts.month ?? 1,
    day: parts.day ?? 1,
    hour: (parts.hour ?? 0) % 24,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  };
}

/** The zone's UTC offset at an instant, in ms (local = UTC + offset). */
function offsetMs(ms: number, timeZone: string): number {
  const p = localParts(ms, timeZone);
  const asUtc = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour,
    p.minute,
    p.second,
  );
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant of a local wall time. A time repeated when clocks go back
 * resolves to the earlier instant; a time skipped when they go forward moves
 * forward by the gap.
 */
function zonedToUtc(date: LocalDate, minutes: number, timeZone: string) {
  const wall =
    Date.UTC(date.year, date.month - 1, date.day) + minutes * MINUTE_MS;
  const o1 = offsetMs(wall, timeZone);
  const t1 = wall - o1;
  const o2 = offsetMs(t1, timeZone);
  if (o1 === o2) return t1;
  const t2 = wall - o2;
  if (offsetMs(t2, timeZone) === o2) return t2;
  return Math.max(t1, t2);
}

function addDays(date: LocalDate, days: number): LocalDate {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

/**
 * Open intervals [from, to) in UTC ms, in order, from `start`'s local day.
 *
 * @yields Each open interval as `[from, to]`, earliest first.
 */
function* openIntervals(
  start: number,
  calendar: SlaCalendar & { week: NonNullable<SlaCalendar["week"]> },
): Generator<readonly [number, number]> {
  const first = localParts(start, calendar.timeZone);
  for (let i = 0; i < MAX_SCAN_DAYS; i += 1) {
    const date = addDays(first, i);
    const weekday = new Date(
      Date.UTC(date.year, date.month - 1, date.day),
    ).getUTCDay();
    for (const [open, close] of calendar.week[weekday] ?? []) {
      const from = zonedToUtc(date, open, calendar.timeZone);
      const to =
        close === DAY_MINUTES
          ? zonedToUtc(addDays(date, 1), 0, calendar.timeZone)
          : zonedToUtc(date, close, calendar.timeZone);
      if (to > from && to > start) yield [Math.max(from, start), to];
    }
  }
}

// ---------------------------------------------------------------------------
// Business time
// ---------------------------------------------------------------------------

/**
 * The instant `minutes` of business time after `start`; null when the
 * schedule leaves no time for it within the scan limit.
 */
export function addBusinessMinutes(
  start: Date,
  minutes: number,
  calendar: SlaCalendar,
): Date | null {
  const budget = Math.round(minutes * MINUTE_MS);
  if (budget <= 0) return start;
  const { week } = calendar;
  if (!week) return new Date(start.getTime() + budget);
  let remaining = budget;
  for (const [from, to] of openIntervals(start.getTime(), {
    ...calendar,
    week,
  })) {
    const length = to - from;
    if (remaining <= length) return new Date(from + remaining);
    remaining -= length;
  }
  return null;
}

/** Business time in [from, to), in ms (0 when `to` is not after `from`). */
export function businessMsBetween(
  from: Date,
  to: Date,
  calendar: SlaCalendar,
): number {
  const start = from.getTime();
  const end = to.getTime();
  if (end <= start) return 0;
  const { week } = calendar;
  if (!week) return end - start;
  let total = 0;
  for (const [open, close] of openIntervals(start, { ...calendar, week })) {
    if (open >= end) break;
    total += Math.min(close, end) - open;
  }
  return total;
}

/** Whether the clock runs at `at`. */
export function isOpenAt(at: Date, calendar: SlaCalendar): boolean {
  const { week } = calendar;
  if (!week) return true;
  const ms = at.getTime();
  for (const [open] of openIntervals(ms, { ...calendar, week })) {
    return open <= ms;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

function instance(
  target: SlaTarget,
  startedAt: Date,
  minutes: number,
  calendar: SlaCalendar,
  completedAt: Date | null,
  endedAt: Date | null,
): SlaInstance {
  return {
    target,
    startedAt,
    dueAt: addBusinessMinutes(startedAt, minutes, calendar),
    nearAt: addBusinessMinutes(
      startedAt,
      minutes * NEAR_BREACH_RATIO,
      calendar,
    ),
    completedAt,
    stoppedAt: completedAt ? null : endedAt,
  };
}

/**
 * Every deadline of one SLA cycle (a stay in the human queue):
 * - first response: from the start to the first staff reply;
 * - next response: each visitor message after a staff reply starts a wait
 *   that the next staff reply ends;
 * - resolution: from the start to the end of the cycle (resolved, or handed
 *   back to the AI).
 * A cycle that starts already answered (`answeredAt`: a policy matched only
 * after staff replied in this queue stay) has no first response, and its
 * waits never count from before the start.
 * `messages` are the conversation's visitor and staff messages since the
 * start (since `answeredAt` when set), oldest first; anything after
 * `endedAt` is ignored.
 */
export function slaInstances(input: {
  startedAt: Date;
  endedAt: Date | null;
  answeredAt?: Date | null;
  targets: SlaTargets;
  messages: ReadonlyArray<{ senderType: "visitor" | "human"; at: Date }>;
  calendar: SlaCalendar;
}): SlaInstance[] {
  const { startedAt, endedAt, targets, calendar } = input;
  const answeredAt = input.answeredAt ?? null;
  const from = answeredAt && answeredAt < startedAt ? answeredAt : startedAt;
  const messages = input.messages.filter(
    (m) => m.at >= from && (!endedAt || m.at <= endedAt),
  );
  const out: SlaInstance[] = [];

  const firstReply =
    answeredAt ?? messages.find((m) => m.senderType === "human")?.at ?? null;
  if (targets.firstResponseMinutes !== null && !answeredAt) {
    out.push(
      instance(
        "first_response",
        startedAt,
        targets.firstResponseMinutes,
        calendar,
        firstReply,
        endedAt,
      ),
    );
  }

  if (targets.nextResponseMinutes !== null && firstReply) {
    let waitingSince: Date | null = null;
    for (const m of messages) {
      if (m.at < firstReply) continue;
      if (m.senderType === "visitor" && !waitingSince) {
        waitingSince = m.at < startedAt ? startedAt : m.at;
      }
      if (m.senderType === "human" && waitingSince) {
        out.push(
          instance(
            "next_response",
            waitingSince,
            targets.nextResponseMinutes,
            calendar,
            m.at,
            endedAt,
          ),
        );
        waitingSince = null;
      }
    }
    if (waitingSince) {
      out.push(
        instance(
          "next_response",
          waitingSince,
          targets.nextResponseMinutes,
          calendar,
          null,
          endedAt,
        ),
      );
    }
  }

  if (targets.resolutionMinutes !== null) {
    out.push(
      instance(
        "resolution",
        startedAt,
        targets.resolutionMinutes,
        calendar,
        endedAt,
        endedAt,
      ),
    );
  }
  return out;
}

/**
 * A target's state at `now`. A completed target is met when it completed by
 * its deadline. One the cycle stopped is missed when the deadline passed
 * before the stop, else cancelled (no outcome).
 */
export function slaState(item: SlaInstance, now: Date): SlaState {
  if (item.completedAt) {
    return !item.dueAt || item.completedAt <= item.dueAt ? "met" : "breached";
  }
  const judgedAt = item.stoppedAt ?? now;
  if (item.dueAt && judgedAt >= item.dueAt) return "breached";
  if (item.stoppedAt) return "cancelled";
  if (item.nearAt && now >= item.nearAt) return "at_risk";
  return "running";
}

/** The most urgent target still running (earliest deadline), or null. */
export function slaSummary(
  instances: readonly SlaInstance[],
  now: Date,
  calendar: SlaCalendar,
): SlaSummary | null {
  const running = instances
    .filter((item) => !item.completedAt && !item.stoppedAt)
    .sort(
      (a, b) =>
        (a.dueAt?.getTime() ?? Number.POSITIVE_INFINITY) -
        (b.dueAt?.getTime() ?? Number.POSITIVE_INFINITY),
    );
  const item = running[0];
  if (!item) return null;
  const state = slaState(item, now);
  const { dueAt } = item;
  return {
    target: item.target,
    state: state === "at_risk" || state === "breached" ? state : "running",
    dueAt,
    remainingMs: !dueAt
      ? null
      : now < dueAt
        ? businessMsBetween(now, dueAt, calendar)
        : -businessMsBetween(dueAt, now, calendar),
    paused: !isOpenAt(now, calendar),
  };
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

export interface SlaPolicyRule {
  enabled: boolean;
  priorities: readonly string[];
  channels: readonly string[];
  labelIds: readonly string[];
}

/**
 * The first enabled policy (callers pass them in order) whose rules all
 * match: priority and channel in the policy's lists, and at least one of its
 * labels on the conversation. An empty list matches anything.
 */
export function pickSlaPolicy<P extends SlaPolicyRule>(
  policies: readonly P[],
  conversation: {
    priority: string;
    channel: string;
    labelIds: readonly string[];
  },
): P | null {
  return (
    policies.find(
      (policy) =>
        policy.enabled &&
        (policy.priorities.length === 0 ||
          policy.priorities.includes(conversation.priority)) &&
        (policy.channels.length === 0 ||
          policy.channels.includes(conversation.channel)) &&
        (policy.labelIds.length === 0 ||
          policy.labelIds.some((id) => conversation.labelIds.includes(id))),
    ) ?? null
  );
}
