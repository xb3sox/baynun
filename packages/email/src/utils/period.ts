import { gregorianLocale } from "@workspace/i18n";
import { isValidTimeZone } from "@workspace/shared/utils";

const DAY_MS = 24 * 60 * 60 * 1000;

const write = (at: number, locale: string, day?: "numeric") =>
  new Intl.DateTimeFormat(gregorianLocale(locale), {
    timeZone: "UTC",
    day,
    month: "long",
    year: "numeric",
  }).format(at);

/** An ISO week by the Monday it starts on: "2026-W50" is 7 December 2026. */
export const weekStart = (week: string, locale: string) => {
  const [, year, number] = week.match(/^(\d{4})-W(\d{2})$/) ?? [];
  if (!year) return week;
  // 4 January is always in week 1.
  const inWeek = Date.UTC(Number(year), 0, 4 + (Number(number) - 1) * 7);
  const sinceMonday = (new Date(inWeek).getUTCDay() + 6) % 7;
  return write(inWeek - sinceMonday * DAY_MS, locale, "numeric");
};

/** "2026-12" is December 2026. */
export const monthName = (month: string, locale: string) => {
  const [, year, number] = month.match(/^(\d{4})-(\d{2})$/) ?? [];
  if (!year) return month;
  return write(Date.UTC(Number(year), Number(number) - 1), locale);
};

/**
 * "Riyadh time"; a zone's Arabic name says the country: "توقيت مصر". An Etc id
 * names no place and its sign is reversed (Etc/GMT-3 is GMT+3), so Intl names it.
 */
const zoneName = (at: Date, timeZone: string, locale: string) =>
  locale === "ar" || /^etc\//i.test(timeZone)
    ? new Intl.DateTimeFormat(gregorianLocale(locale), {
        timeZone,
        timeZoneName: locale === "ar" ? "shortGeneric" : "long",
      })
        .formatToParts(at)
        .find(({ type }) => type === "timeZoneName")?.value
    : `${timeZone.split("/").at(-1)?.replaceAll("_", " ")} time`;

/**
 * An appointment as a person says it: its day, its hour and whose clock. Null
 * when the date or the zone cannot be read.
 */
export const appointmentTime = (
  iso: string,
  timeZone: string,
  locale: string,
) => {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime()) || !isValidTimeZone(timeZone)) return null;

  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(gregorianLocale(locale), {
      timeZone,
      ...options,
    }).format(at);

  return {
    day: format({
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    }),
    hour: format({ hour: "numeric", minute: "2-digit", hour12: true }),
    zone: zoneName(at, timeZone, locale) ?? timeZone,
  };
};
