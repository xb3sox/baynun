/** Percent of a monthly limit an owner hears about, ascending (#414, #1129). */
export const QUOTA_THRESHOLDS = [80, 100] as const;

export type QuotaThreshold = (typeof QUOTA_THRESHOLDS)[number];

/** The highest threshold `used` has reached, or null below the first. */
export function reachedThreshold(
  used: number,
  limit: number,
): QuotaThreshold | null {
  if (limit <= 0) return null;
  let reached: QuotaThreshold | null = null;
  for (const threshold of QUOTA_THRESHOLDS) {
    if (used * 100 >= limit * threshold) reached = threshold;
  }
  return reached;
}
