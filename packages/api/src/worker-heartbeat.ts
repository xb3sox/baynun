import { and, eq, gt, sql } from "@workspace/db";
import { workerHeartbeat } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

/** Every worker instance writes this one row; the newest beat wins. */
const HEARTBEAT_ID = "worker";

/** Without a beat for this long the worker counts as down or stuck. */
export const WORKER_HEARTBEAT_MAX_AGE_MS = 5 * 60_000;

/** Records that a worker is alive and none of its loops is stuck. */
export async function recordWorkerHeartbeat(): Promise<void> {
  await db
    .insert(workerHeartbeat)
    .values({ id: HEARTBEAT_ID, beatAt: sql`now()` })
    .onConflictDoUpdate({
      target: workerHeartbeat.id,
      set: { beatAt: sql`now()` },
    });
}

/** Throws unless a worker beat within the limit; never having beaten counts as down. */
export async function assertWorkerHeartbeatFresh(): Promise<void> {
  const [fresh] = await db
    .select({ id: workerHeartbeat.id })
    .from(workerHeartbeat)
    .where(
      and(
        eq(workerHeartbeat.id, HEARTBEAT_ID),
        gt(
          workerHeartbeat.beatAt,
          sql`now() - make_interval(secs => ${WORKER_HEARTBEAT_MAX_AGE_MS / 1000})`,
        ),
      ),
    );
  if (!fresh) throw new Error("No fresh worker heartbeat");
}
