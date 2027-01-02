/** An hour of the day as people say it: "9:00 PM". */
export function formatHour(hour: number, locale: string): string {
  return keepEnd(
    new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
      numberingSystem: "latn",
    }).format(Date.UTC(2026, 0, 1, hour)),
  );
}

/** "9:00 PM" never breaks before its last word. */
export const keepEnd = (time: string) => time.replace(/ (?=\S+$)/, "\u00a0");

export const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
