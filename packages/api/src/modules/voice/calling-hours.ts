/**
 * Calling hours of outbound call campaigns (issue #530). A call may start
 * only on an allowed local weekday, from the `start` hour up to (not
 * including) the `end` hour, in the campaign's IANA time zone. Pure, so the
 * worker and its tests share one clock.
 *
 * Saudi defaults, this project's conservative reading (not a quote of a
 * CST rule; to be confirmed by legal review before launch): calls between
 * 09:00 and 21:00 Riyadh time, and not on Friday unless the owner adds it.
 * The owner may narrow the hours, never widen them past
 * `CALLING_HOURS_LIMIT`; Saudi numbers are always held to it in Riyadh time.
 */

/** The widest window an owner may set (local hours). */
export const CALLING_HOURS_LIMIT = { start: 9, end: 21 } as const;

/** Sunday..Thursday and Saturday (0 = Sunday); Friday off. */
export const DEFAULT_CALLING_DAYS: readonly number[] = [0, 1, 2, 3, 4, 6];

export interface CallingWindow {
  /** First local hour a call may start in (0-23). */
  start: number;
  /** Local hour calls stop (1-24, exclusive). */
  end: number;
  /** Local weekdays allowed (0 = Sunday). */
  days: readonly number[];
  timeZone: string;
}

const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function localClock(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(at);
  const part = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return {
    weekday: WEEKDAYS[part("weekday")] ?? -1,
    hour: Number(part("hour")),
    minute: Number(part("minute")),
  };
}

export function isWithinCallingWindow(at: Date, window: CallingWindow) {
  const { weekday, hour } = localClock(at, window.timeZone);
  return (
    window.days.includes(weekday) && hour >= window.start && hour < window.end
  );
}

/** `at` itself when a call may start then, else the next allowed start. */
export function nextCallTime(at: Date, window: CallingWindow): Date {
  let candidate = at;
  // Hour steps over at most eight days (a daylight-saving shift included).
  for (let step = 0; step < 8 * 24 + 2; step += 1) {
    if (isWithinCallingWindow(candidate, window)) return candidate;
    const { minute } = localClock(candidate, window.timeZone);
    const next = new Date(candidate.getTime() + (60 - minute) * 60_000);
    next.setUTCSeconds(0, 0);
    candidate = next;
  }
  return candidate;
}
