import type { AgentBusinessHours } from "@workspace/db/schema";

/**
 * Pure business-hours gate for an agent (no db, no env): open/closed for an
 * instant in the agent's time zone. Split out of `service.ts` so it can be
 * unit tested without a database (issue #78).
 */

const WEEKDAY_TO_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export const DEFAULT_OUT_OF_HOURS_MESSAGE =
  "We are currently outside of business hours. Please leave your contact details and we will follow up soon.";

const DEFAULT_OUT_OF_HOURS_MESSAGE_AR =
  "نحن خارج أوقات العمل الآن. اترك بيانات التواصل وسنرد عليك قريبًا.";

function parseHHMM(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours === 24 && minutes === 0) {
    return 24 * 60;
  }
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return null;
  }
  return hours * 60 + minutes;
}

export function evaluateBusinessHours(
  businessHours: AgentBusinessHours | null | undefined,
  now: Date = new Date(),
  /** The agent's own language, for the reply it has not written itself. */
  language?: "ar" | "en",
): { isOpen: boolean; outOfHoursMessage?: string } {
  if (!businessHours || !businessHours.enabled) {
    return { isOpen: true };
  }

  const outOfHoursMessage =
    businessHours.outOfHoursMessage?.trim() ||
    (language === "ar"
      ? DEFAULT_OUT_OF_HOURS_MESSAGE_AR
      : DEFAULT_OUT_OF_HOURS_MESSAGE);

  if (businessHours.schedule.length === 0) {
    return { isOpen: false, outOfHoursMessage };
  }

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: businessHours.timezone || "UTC",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  }

  const parts = formatter.formatToParts(now);
  const weekdayLabel = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  const rawHour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");

  const dayOfWeek = WEEKDAY_TO_INDEX[weekdayLabel] ?? 1;
  const currentMinutes = hour * 60 + minute;

  const isWithinSlot = businessHours.schedule.some((slot) => {
    if (slot.dayOfWeek !== dayOfWeek) return false;
    const startMin = parseHHMM(slot.startTime);
    const endMin = parseHHMM(slot.endTime);
    if (startMin === null || endMin === null || startMin >= endMin) {
      return false;
    }
    return currentMinutes >= startMin && currentMinutes < endMin;
  });

  if (isWithinSlot) {
    return { isOpen: true };
  }

  return { isOpen: false, outOfHoursMessage };
}
