import { logger } from "@workspace/shared/logger";

import { getMigrationStatus } from "../migration-status";
import { checkPgvectorVersion } from "../pgvector";
import { db } from "../server";

async function main(): Promise<number> {
  const { applied: appliedMigrations, pending: pendingMigrations } =
    await getMigrationStatus(db);

  logger.info("\nApplied migrations:");
  if (appliedMigrations.length === 0) {
    logger.info("(none)");
  } else {
    appliedMigrations.forEach((entry) => logger.info(`- ${entry.tag}`));
  }

  logger.info("\nPending migrations:");
  if (pendingMigrations.length === 0) {
    logger.info("(none)");
  } else {
    pendingMigrations.forEach((entry) => logger.info(`- ${entry.tag}`));
  }

  // Pending migrations still exit 0 (read the output); an unusable pgvector
  // exits 1 so a deploy stops here (#463).
  const pgvector = await checkPgvectorVersion(db);
  logger.info(
    `\npgvector: ${pgvector.version ?? "(not installed)"} (minimum ${pgvector.minimum})`,
  );
  if (pgvector.problem) {
    logger.error(pgvector.problem);
    return 1;
  }
  return 0;
}

void main()
  .catch((err) => {
    logger.error(err);
    return 1;
  })
  .then((exitCode) => {
    process.exit(exitCode);
  });
