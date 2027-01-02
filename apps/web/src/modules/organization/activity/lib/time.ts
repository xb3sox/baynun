import { gregorianLocale } from "@workspace/i18n";

import { fromZonedInputValue } from "~/modules/common/records/format";

/** The day after a `YYYY-MM-DD`. */
function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return "";
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** When a day starts in the zone; an hour late where clocks skip midnight. */
const startOf = (day: string, timeZone: string) =>
  fromZonedInputValue(`${day}T00:00`, timeZone) ??
  fromZonedInputValue(`${day}T01:00`, timeZone);

/** The picked days as instants, `to` itself left out, on the zone's clock. */
export function dayRangeIn(
  timeZone: string,
  from: string,
  to: string,
): { from?: string; to?: string } {
  const start = startOf(from, timeZone);
  const end = startOf(nextDay(to), timeZone);
  return { ...(start ? { from: start } : {}), ...(end ? { to: end } : {}) };
}

/** "Today", "Yesterday", "Dec 12"; the year only when it is not this one. */
export function formatWhen(
  value: string,
  locale: string,
  timeZone: string,
  now = new Date(),
): { day: string; time: string } {
  const at = new Date(value);
  const text = (date: Date, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(gregorianLocale(locale), {
      ...options,
      numberingSystem: "latn",
      timeZone,
    }).format(date);
  const dayOf = (date: Date) => text(date, { dateStyle: "short" });
  const yearOf = (date: Date) => text(date, { year: "numeric" });
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const ago = [now, yesterday].findIndex((day) => dayOf(day) === dayOf(at));
  return {
    day:
      ago === -1
        ? text(at, {
            day: "numeric",
            month: "short",
            ...(yearOf(at) === yearOf(now) ? {} : { year: "numeric" }),
          })
        : daysAgo(ago, locale),
    time: text(at, { hour: "numeric", minute: "2-digit" }),
  };
}

function daysAgo(days: number, locale: string): string {
  const word = new Intl.RelativeTimeFormat(gregorianLocale(locale), {
    numeric: "auto",
  }).format(-days, "day");
  return word.charAt(0).toLocaleUpperCase(locale) + word.slice(1);
}

/** The whole date and time, for the hover text. */
export const formatFull = (value: string, locale: string, timeZone: string) =>
  new Intl.DateTimeFormat(gregorianLocale(locale), {
    dateStyle: "medium",
    timeStyle: "short",
    numberingSystem: "latn",
    timeZone,
  }).format(new Date(value));
