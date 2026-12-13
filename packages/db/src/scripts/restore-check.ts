import { logger } from "@workspace/shared/logger";

import {
  createRestoreCheckDatabase,
  formatRestoreCheckReport,
  listBucketKeys,
  runRestoreCheck,
} from "../restore-check";

/**
 * Proves a restored database and bucket are usable (#703, go-live G5/G6).
 * Reads DATABASE_URL and the S3_* settings; only reads. Exits 0 when every
 * check passes, 1 otherwise. Never prints the connection string.
 */
async function main(): Promise<number> {
  const database = createRestoreCheckDatabase();
  try {
    const report = await runRestoreCheck({
      database,
      listKeys: listBucketKeys,
    });
    formatRestoreCheckReport(report).forEach((line) => logger.info(line));
    return report.ok ? 0 : 1;
  } finally {
    await database.$client.end();
  }
}

void main()
  .catch((err: unknown) => {
    // Messages only: an error object can carry connection options.
    logger.error(`restore:check FAILED: ${describeError(err)}`);
    return 1;
  })
  .then((exitCode) => {
    process.exit(exitCode);
  });

/** The error's message and its cause's (drizzle wraps the database error). */
function describeError(err: unknown): string {
  if (!(err instanceof Error)) {
    return String(err);
  }
  return err.cause instanceof Error
    ? `${err.message.split("\n")[0]}: ${err.cause.message}`
    : err.message;
}
