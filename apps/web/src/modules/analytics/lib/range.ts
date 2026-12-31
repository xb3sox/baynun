import { DEFAULT_TIME_ZONE } from "@workspace/shared/constants";

/** The choices beside the calendar, the same as on the overview. */
export const TEAM_PRESETS = [7, 30, 90] as const;
export type TeamPreset = (typeof TEAM_PRESETS)[number];

/** Days shown when the address names none (as the API does). */
export const DEFAULT_DAYS = 30;
/** The longest range the API reads at once. */
const MAX_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface TeamRange {
  /** First and last day, `YYYY-MM-DD`, both counted. */
  readonly from: string;
  readonly to: string;
}

const startOf = (day: string) => Date.parse(`${day}T00:00:00.000Z`);

/** A day that exists, written as `YYYY-MM-DD`. */
const isDay = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const start = startOf(value);
  return (
    !Number.isNaN(start) && new Date(start).toISOString().startsWith(value)
  );
};

const addDays = (day: string, days: number) =>
  new Date(startOf(day) + days * DAY_MS).toISOString().slice(0, 10);

/** Today's date in the workspace's own time zone. */
export function todayIn(
  timeZone: string = DEFAULT_TIME_ZONE,
  now: Date = new Date(),
): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export const presetRange = (days: TeamPreset, today: string): TeamRange => ({
  from: addDays(today, 1 - days),
  to: today,
});

/**
 * The days an address asks for, filled in as the API does, or null when it
 * would refuse them: not a day, the last before the first, or too long.
 */
export function parseTeamRange(
  asked: { from: string | null; to: string | null },
  today: string,
): TeamRange | null {
  const to = asked.to ?? today;
  if (!isDay(to)) return null;
  const from = asked.from ?? addDays(to, 1 - DEFAULT_DAYS);
  if (!isDay(from)) return null;
  const days = (startOf(to) - startOf(from)) / DAY_MS + 1;
  return days >= 1 && days <= MAX_DAYS ? { from, to } : null;
}

/** Which of the choices a range is, if any. */
export const presetOf = (range: TeamRange, today: string) =>
  TEAM_PRESETS.find((days) => {
    const preset = presetRange(days, today);
    return preset.from === range.from && preset.to === range.to;
  });
