/** Default time in-flight work may take after shutdown starts. */
export const DEFAULT_DRAIN_TIMEOUT_MS = 30_000;

/** Upper bound (10 min); setTimeout would treat anything above 2^31-1 ms as 1 ms. */
export const MAX_DRAIN_TIMEOUT_MS = 10 * 60_000;

/**
 * The drain deadline from `WORKER_DRAIN_MS` (milliseconds), else 30 s. Set it
 * below the platform's stop grace period: Docker's is set by the runbook
 * (`--stop-timeout 45`), Cloud Run kills about 10 s after SIGTERM. A value
 * that is not a positive whole number is ignored; one above 10 minutes is
 * capped at 10 minutes.
 */
export function drainTimeoutFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const raw = env.WORKER_DRAIN_MS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_DRAIN_TIMEOUT_MS;
  const ms = Number(raw);
  if (ms <= 0) return DEFAULT_DRAIN_TIMEOUT_MS;
  return Math.min(ms, MAX_DRAIN_TIMEOUT_MS);
}

/**
 * Time left for flushing error tracking on the way out (#702): what remains
 * of the drain deadline, or the whole drain time when shutdown never started
 * (a crash). Once the deadline is spent, at most 1 s, so the "drain deadline
 * exceeded" error still goes out before the platform's kill.
 */
export function flushBudgetMs(
  drainTimeoutMs: number,
  drainDeadline: number | undefined,
  now: number = Date.now(),
): number {
  const remaining =
    drainDeadline === undefined ? drainTimeoutMs : drainDeadline - now;
  return Math.max(Math.min(1000, drainTimeoutMs), remaining);
}
