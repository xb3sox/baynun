/**
 * Number and date formatting for the workspace Home and Analytics. Everything
 * goes through `Intl` with the UI language, like the rest of the app; days
 * are the API's UTC day keys (`YYYY-MM-DD`), so they are formatted in UTC too.
 */

/** Periods the Home offers; Analytics adds a quarter. */
export const OVERVIEW_PERIODS = [7, 30] as const;
export const ANALYTICS_PERIODS = [7, 30, 90] as const;
export type OverviewPeriod = (typeof ANALYTICS_PERIODS)[number];

/** `?period=30` → 30 when offered; anything else is the default 7 days. */
export function parsePeriod(
  value: string | string[] | undefined,
  periods: readonly OverviewPeriod[] = OVERVIEW_PERIODS,
): OverviewPeriod {
  const raw = Array.isArray(value) ? value[0] : value;
  return periods.find((p) => String(p) === raw) ?? 7;
}

export type Delta =
  | { kind: "change"; direction: "up" | "down"; percent: string }
  | { kind: "same" }
  /** Some now, none in the previous period: no meaningful percent. */
  | { kind: "new" };

/**
 * Change against the previous equal period as a signed whole percent in the
 * UI language; null when both periods are empty.
 */
export function computeDelta(
  current: number,
  previous: number,
  locale: string,
): Delta | null {
  if (previous <= 0) return current > 0 ? { kind: "new" } : null;
  const change = (current - previous) / previous;
  // Symmetric: under half a percent either way rounds to no change.
  if (Math.abs(change) < 0.005) return { kind: "same" };
  return {
    kind: "change",
    direction: change > 0 ? "up" : "down",
    percent: new Intl.NumberFormat(locale, {
      numberingSystem: "latn",
      style: "percent",
      maximumFractionDigits: 0,
      signDisplay: "exceptZero",
    }).format(change),
  };
}

/**
 * How far a count moved against the period before, in whole things: at a
 * shop's small numbers "up 2" says more than "+100%". Null when that period
 * is no longer kept.
 */
export function countChange(
  current: number,
  previous: number | undefined,
): { direction: "up" | "down" | "same"; by: number } | null {
  if (previous === undefined) return null;
  const change = current - previous;
  return {
    direction: change > 0 ? "up" : change < 0 ? "down" : "same",
    by: Math.abs(change),
  };
}

export function formatCount(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { numberingSystem: "latn" }).format(
    value,
  );
}

/**
 * Average USD cost of one AI reply (three significant digits: a reply often
 * costs a fraction of a cent); null when there were no replies.
 */
export function formatCostPerReply(
  costUsd: number,
  replies: number,
  locale: string,
): string | null {
  if (replies <= 0) return null;
  return new Intl.NumberFormat(locale, {
    numberingSystem: "latn",
    style: "currency",
    currency: "USD",
    maximumSignificantDigits: 3,
  }).format(costUsd / replies);
}

/** Share as a whole percent in the UI language; null when there is no base. */
export function formatShare(
  part: number,
  total: number,
  locale: string,
): string | null {
  if (total <= 0) return null;
  return new Intl.NumberFormat(locale, {
    numberingSystem: "latn",
    style: "percent",
    maximumFractionDigits: 0,
  }).format(part / total);
}

/** The unit a duration reads in, with the decimals it keeps. */
const DURATION_UNITS = [
  { unit: "day", seconds: 86_400, digits: 1 },
  { unit: "hour", seconds: 3600, digits: 1 },
  { unit: "minute", seconds: 60, digits: 0 },
] as const;

/**
 * Seconds as one short unit in the UI language ("45 sec", "5 min", "1.5 hr",
 * "2 days"): the largest unit the duration fills. Null stays null (nothing
 * to time).
 */
export function formatDuration(
  seconds: number | null,
  locale: string,
): string | null {
  if (seconds === null) return null;
  const match = DURATION_UNITS.find((entry) => seconds >= entry.seconds);
  return new Intl.NumberFormat(locale, {
    numberingSystem: "latn",
    style: "unit",
    unit: match?.unit ?? "second",
    unitDisplay: "short",
    maximumFractionDigits: match?.digits ?? 0,
  }).format(seconds / (match?.seconds ?? 1));
}

/**
 * An IANA zone as its name in the UI language ("Arabian Standard Time"),
 * the id itself when the runtime has no name for it.
 */
export function formatTimeZone(timeZone: string, locale: string): string {
  try {
    return (
      new Intl.DateTimeFormat(locale, {
        numberingSystem: "latn",
        timeZone,
        timeZoneName: "longGeneric",
      })
        .formatToParts(new Date())
        .find((part) => part.type === "timeZoneName")?.value ?? timeZone
    );
  } catch {
    return timeZone;
  }
}

const dayDate = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** A UTC day key as "3 Dec" (short) or "3 Dec 2026" (long). */
export function formatDay(
  day: string,
  locale: string,
  style: "short" | "long" = "short",
): string {
  return new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    day: "numeric",
    month: "short",
    ...(style === "long" ? { year: "numeric" } : {}),
    timeZone: "UTC",
  }).format(dayDate(day));
}

/** Total and busiest day of a daily series (the first one on a tie). */
export function summarizeSeries(
  series: readonly { date: string; conversations: number }[],
) {
  let total = 0;
  let busiest: { date: string; conversations: number } | null = null;
  for (const point of series) {
    total += point.conversations;
    if (
      point.conversations > 0 &&
      (!busiest || point.conversations > busiest.conversations)
    ) {
      busiest = point;
    }
  }
  return { total, busiest };
}
