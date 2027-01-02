interface Day {
  readonly date: string;
  readonly conversations: number;
  readonly handedOff: number;
}

/** Up to this many days each one still has room for its own bar. */
const MAX_BARS = 31;
const WEEK = 7;

/** Whether a period is too long to draw a bar for each day. */
export const isWeekly = (days: readonly Day[]) => days.length > MAX_BARS;

/**
 * The days added up in sevens, each named by its first day. Counted back from
 * the last day, so only the first week can be short.
 */
export function toWeeks(days: readonly Day[]) {
  const short = days.length % WEEK;
  const starts = days.flatMap((_, index) =>
    index === 0 || (index - short) % WEEK === 0 ? [index] : [],
  );
  return starts.map((start, index) => {
    const week = days.slice(start, starts[index + 1]);
    const sum = (key: "conversations" | "handedOff") =>
      week.reduce((total, day) => total + day[key], 0);
    return {
      date: days[start]!.date,
      conversations: sum("conversations"),
      handedOff: sum("handedOff"),
    };
  });
}
