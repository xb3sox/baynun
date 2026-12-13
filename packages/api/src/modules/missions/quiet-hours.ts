/**
 * Mission quiet hours (issue #533): no follow-up is sent between the
 * mission's local `start` and `end` hour (in its IANA time zone). Pure, so
 * the worker and its tests share one clock.
 */

export interface QuietHours {
  /** Local hour (0-23) the quiet time starts. */
  start: number;
  /** Local hour (0-23) it ends; equal to `start` means none. */
  end: number;
  timeZone: string;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    const format = new Intl.DateTimeFormat("en-US", { timeZone });
    return format.resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

export function isQuietHour(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end
    ? hour >= start && hour < end
    : hour >= start || hour < end;
}

function localClock(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(at);
  const value = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { hour: value("hour"), minute: value("minute") };
}

/** `at` itself when it is outside quiet hours, else the local end hour. */
export function nextSendTime(at: Date, quiet: QuietHours): Date {
  let candidate = at;
  // At most a day of hour steps (25 covers a daylight-saving shift).
  for (let step = 0; step < 25; step += 1) {
    const { hour, minute } = localClock(candidate, quiet.timeZone);
    if (!isQuietHour(hour, quiet.start, quiet.end)) return candidate;
    const next = new Date(candidate.getTime() + (60 - minute) * 60_000);
    next.setUTCSeconds(0, 0);
    candidate = next;
  }
  return candidate;
}
