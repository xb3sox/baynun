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

/** Stored heartbeat: four may fail before the 5-minute limit is reached. */
export const RECORD_INTERVAL_MS = 60_000;

const MINUTE_MS = 60_000;

/** Passes that make few network calls, each with its own timeout. */
const DEFAULT_MAX_PASS_MS = 15 * MINUTE_MS;

/**
 * Passes that may rightly take longer: an ingestion attempt is cut off by the
 * indexer after 30 minutes, a mission contact is leased for 20, and the rest
 * make up to 50 or more calls in a row, each waiting out its timeout while a
 * mail, payment, chat or storage provider is down.
 */
const LONG_MAX_PASS_MS = 45 * MINUTE_MS;

/** How long one pass of each loop may run before the loop counts as stuck. */
const MAX_PASS_MS = {
  ingestion: LONG_MAX_PASS_MS,
  "whatsapp-outbox": DEFAULT_MAX_PASS_MS,
  "notice-emails": LONG_MAX_PASS_MS,
  "handoff-emails": LONG_MAX_PASS_MS,
  webhooks: DEFAULT_MAX_PASS_MS,
  "conversation-analysis": DEFAULT_MAX_PASS_MS,
  "inbox-automation": DEFAULT_MAX_PASS_MS,
  "weekly-report": LONG_MAX_PASS_MS,
  "billing-reconcile": LONG_MAX_PASS_MS,
  "source-schedule": DEFAULT_MAX_PASS_MS,
  retention: LONG_MAX_PASS_MS,
  sla: DEFAULT_MAX_PASS_MS,
  campaigns: DEFAULT_MAX_PASS_MS,
  missions: LONG_MAX_PASS_MS,
  "voice-campaigns": DEFAULT_MAX_PASS_MS,
  "telegram-outbox": LONG_MAX_PASS_MS,
  "meta-outbox": LONG_MAX_PASS_MS,
  "email-outbox": LONG_MAX_PASS_MS,
  "mailbox-push": LONG_MAX_PASS_MS,
  "ai-margin-alerts": DEFAULT_MAX_PASS_MS,
  "health-digest": DEFAULT_MAX_PASS_MS,
  "win-back": LONG_MAX_PASS_MS,
  "trial-ending": LONG_MAX_PASS_MS,
  "abandoned-carts": DEFAULT_MAX_PASS_MS,
} as const satisfies Record<string, number>;

export type WorkerLoopName = keyof typeof MAX_PASS_MS;

export const maxPassMsOf = (loop: WorkerLoopName): number => MAX_PASS_MS[loop];

/** One loop's marks: a pass began, or the loop is waiting (or over). */
export interface LoopPass {
  begin: () => void;
  idle: () => void;
}

export interface LoopWatch {
  loop: (name: WorkerLoopName) => LoopPass;
  /** Loops whose current pass has run past its limit. */
  stuckLoops: () => { loop: WorkerLoopName; busyMs: number }[];
}

/**
 * Knows how long each loop's current pass has been running. Timers keep
 * firing while a loop hangs on an `await`, so a heartbeat must ask here
 * before it beats. A loop that waits for its next pass is never stuck.
 */
export function createLoopWatch({
  maxPassMs,
  now = () => performance.now(),
}: { maxPassMs?: number; now?: () => number } = {}): LoopWatch {
  const busySince = new Map<WorkerLoopName, number>();
  return {
    loop: (name) => ({
      begin: () => busySince.set(name, now()),
      idle: () => busySince.delete(name),
    }),
    stuckLoops: () =>
      [...busySince]
        .map(([loop, since]) => ({ loop, busyMs: Math.round(now() - since) }))
        .filter(
          ({ loop, busyMs }) => busyMs > (maxPassMs ?? maxPassMsOf(loop)),
        ),
  };
}
