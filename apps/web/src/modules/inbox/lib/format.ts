/**
 * Latin digits in both languages (BRAND §7.2), pinned rather than left to the
 * engine: WebKit's ICU gives a bare "ar" Arabic-Indic digits while Node gives
 * Latin ones, and that mismatch broke hydration of server-rendered counts and
 * times in Safari (#853).
 */
const LATN = { numberingSystem: "latn" } as const;

/**
 * The way a text runs, from its first letter. Undefined when it has none: a
 * number or an emoji leaves the line as the screen has it.
 */
export function textDirection(text: string): "rtl" | "ltr" | undefined {
  const letter = /\p{L}/u.exec(text)?.[0];
  if (!letter) return undefined;
  return /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(letter) ? "rtl" : "ltr";
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "5 minutes ago" for recent activity, a short date once it is a week old. */
export function formatRelativeTime(
  value: string | Date,
  locale: string,
  now: number = Date.now(),
  /** "narrow" gives "5m ago" where room is short. */
  style: "long" | "narrow" = "long",
): string {
  const date = new Date(value);
  const seconds = Math.round((date.getTime() - now) / 1000);
  const abs = Math.abs(seconds);
  const rtf = new Intl.RelativeTimeFormat(locale, {
    ...LATN,
    numeric: "auto",
    style,
  });

  if (abs < MINUTE) return rtf.format(0, "second");
  if (abs < HOUR) return rtf.format(Math.round(seconds / MINUTE), "minute");
  if (abs < DAY) return rtf.format(Math.round(seconds / HOUR), "hour");
  if (abs < 7 * DAY) return rtf.format(Math.round(seconds / DAY), "day");
  return new Intl.DateTimeFormat(locale, {
    ...LATN,
    day: "numeric",
    month: "short",
  }).format(date);
}

export function formatClock(value: string | Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    ...LATN,
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

/** "Nov 30, 2026, 2:05 PM" in the UI language. */
export function formatDateTime(value: string | Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    ...LATN,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

/** Local calendar-day key, used to place day separators in the thread. */
export function dayKey(value: string | Date): string {
  const d = new Date(value);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** "Today" / "Yesterday" in the UI language, otherwise a medium date. */
export function formatDayLabel(
  value: string | Date,
  locale: string,
  now: number = Date.now(),
): string {
  const date = new Date(value);
  const days = Math.round(
    (startOfDay(date.getTime()).getTime() - startOfDay(now).getTime()) /
      (DAY * 1000),
  );
  if (days === 0 || days === -1) {
    const word = new Intl.RelativeTimeFormat(locale, {
      ...LATN,
      numeric: "auto",
    }).format(days, "day");
    return word.charAt(0).toLocaleUpperCase(locale) + word.slice(1);
  }
  return new Intl.DateTimeFormat(locale, {
    ...LATN,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

function startOfDay(ts: number): Date {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Nav badge count in the UI language's digits, capped at "99+". */
export function formatBadgeCount(count: number, locale: string): string {
  const number = new Intl.NumberFormat(locale, LATN);
  return count > 99 ? `${number.format(99)}+` : number.format(count);
}
