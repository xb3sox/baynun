import { logger } from "@workspace/shared/logger";

/** Cloud Run has no container health check: alert when this line stops. */
export const HEARTBEAT_INTERVAL_MS = 5 * 60_000;

/**
 * Logs `Worker heartbeat` (INFO) every intervalMs until the returned stop
 * function is called; runWorker stops it when shutdown starts.
 */
export function startHeartbeat(
  intervalMs: number = HEARTBEAT_INTERVAL_MS,
  beat: () => void = () => logger.info("Worker heartbeat"),
): () => void {
  const timer = setInterval(beat, intervalMs);
  return () => clearInterval(timer);
}
