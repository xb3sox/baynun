import { toAsciiDigits } from "@workspace/shared/visitor-details";

export const MAX_CAPACITY = 500;

/** What the field keeps of what is typed: whole numbers, in either digits. */
export function cleanCapacity(text: string): string {
  return toAsciiDigits(text).replace(/\D/g, "").slice(0, 3);
}

/**
 * How many open conversations one person takes. Blank means no limit (null);
 * anything but a whole number in range is no answer (undefined).
 */
export function parseCapacity(text: string): number | null | undefined {
  const digits = text.trim();
  if (digits === "") return null;
  if (!/^\d+$/.test(digits)) return undefined;
  const value = Number(digits);
  return value <= MAX_CAPACITY ? value : undefined;
}
