import { numberLocale } from "@workspace/i18n";

import {
  dateTileParts,
  formatDateTime,
  toZonedInputValue,
} from "~/modules/common/records/format";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The calendar day of an instant in a zone, as a number to subtract. */
const dayIn = (time: string | number, timeZone: string) =>
  Date.parse(toZonedInputValue(new Date(time), timeZone).slice(0, 10)) / DAY_MS;

/** "Tomorrow, 4:30 PM"; further away "Sat, Jan 2, 4:30 PM". */
export function formatSlot(
  time: string,
  locale: string,
  timeZone: string,
  now: number,
): string {
  const days = dayIn(time, timeZone) - dayIn(now, timeZone);
  if (Math.abs(days) > 1) return formatDateTime(time, locale, timeZone);
  const day = new Intl.RelativeTimeFormat(numberLocale(locale), {
    numeric: "auto",
  }).format(days, "day");
  const clock = dateTileParts(time, locale, timeZone).time;
  const comma = locale.startsWith("ar") ? "،" : ",";
  return `${day.charAt(0).toUpperCase()}${day.slice(1)}${comma} ${clock}`;
}
