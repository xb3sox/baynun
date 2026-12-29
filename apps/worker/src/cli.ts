import "@workspace/api/startup-guard";
// Next: points DATABASE_URL at the unpooled URL before any client opens (#135).
import "./database-url";
import { setOtelServiceName } from "@workspace/api/lib/otel";
import { recordWorkerHeartbeat } from "@workspace/api/worker-heartbeat";
import { checkPgvectorVersion } from "@workspace/db/pgvector";
import { db } from "@workspace/db/server";
import { captureException, flush } from "@workspace/monitoring-web/server";
import { logger } from "@workspace/shared/logger";

import { drainTimeoutFromEnv } from "./drain";
import { isErrorTrackingEnabled, startErrorTracking } from "./error-tracking";
import { runWorker } from "./index";

setOtelServiceName("baynun-worker");

// Error-level log lines go to PostHog when NEXT_PUBLIC_POSTHOG_KEY is set (#702).
const errorTracking = startErrorTracking(
  isErrorTrackingEnabled() ? { captureException, flush } : null,
);

async function main() {
  const controller = new AbortController();
  let fatal = false;

  const handleShutdown = (sig: string) => {
    logger.info({ signal: sig }, "Shutting down Baynun ingestion worker");
    controller.abort();
  };

  process.on("SIGINT", () => handleShutdown("SIGINT"));
  process.on("SIGTERM", () => handleShutdown("SIGTERM"));
  // Log, then drain and exit 1 instead of carrying on in an unknown state.
  process.on("unhandledRejection", (reason: unknown) => {
    logger.error(
      { errorName: reason instanceof Error ? reason.name : typeof reason },
      "Unhandled promise rejection in worker",
    );
    fatal = true;
    controller.abort();
  });

  // Fail fast on a database whose pgvector is too old for retrieval (#463).
  const pgvector = await checkPgvectorVersion(db);
  if (pgvector.problem) {
    logger.error(
      { pgvectorVersion: pgvector.version, minimum: pgvector.minimum },
      pgvector.problem,
    );
    await errorTracking.flush(drainTimeoutFromEnv());
    await db.$client.end({ timeout: 5 });
    process.exit(1);
  }

  logger.info("Starting Baynun background ingestion worker");
  const exitCode = await runWorker({
    signal: controller.signal,
    drainTimeoutMs: drainTimeoutFromEnv(),
    closePool: () => db.$client.end({ timeout: 5 }),
    flushErrors: errorTracking.flush,
    recordHeartbeat: recordWorkerHeartbeat,
  });
  logger.info({ exitCode }, "Baynun ingestion worker stopped");
  // A job stuck past the drain deadline would keep the process alive.
  process.exit(fatal ? 1 : exitCode);
}

main().catch((error: unknown) => {
  logger.error(
    { errorName: error instanceof Error ? error.name : "Error" },
    "Ingestion worker exited with error",
  );
  void errorTracking
    .flush(drainTimeoutFromEnv())
    .finally(() => process.exit(1));
});
