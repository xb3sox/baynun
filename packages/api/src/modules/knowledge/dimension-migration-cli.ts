import { parseArgs } from "node:util";

import { createDatabase, SESSION_DATABASE_URL } from "@workspace/db/server";

import {
  abortDimensionMigration,
  backfillDimensionMigration,
  buildDimensionMigrationIndex,
  dimensionMigrationStatus,
  planDimensionMigration,
  prepareDimensionMigration,
  swapDimensionMigration,
} from "./dimension-migration";

/**
 * Stored-dimension migration (issue #199). Run each step in order; see
 * docs/runbooks/embedding-dimension-migration.md.
 *
 *   embeddings:dimension status
 *   embeddings:dimension prepare --model <name> --dimensions <n>
 *   embeddings:dimension backfill [--max-usd <usd>] [--batch-size <n>]
 *   embeddings:dimension index
 *   embeddings:dimension swap
 *   embeddings:dimension abort
 */

const USAGE =
  "Usage: embeddings:dimension <status|prepare|backfill|index|swap|abort> [--model <name> --dimensions <n>] [--max-usd <usd>] [--batch-size <n>]";

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      model: { type: "string" },
      dimensions: { type: "string" },
      "max-usd": { type: "string" },
      "batch-size": { type: "string" },
    },
  });
  const step = positionals[0];
  // One connection, no lock wait limit: the concurrent index build waits
  // for older transactions; the swap sets its own limit.
  const executor = createDatabase(SESSION_DATABASE_URL, {
    max: 1,
    connection: { lock_timeout: 0 },
  });
  try {
    switch (step) {
      case "status":
        print(await dimensionMigrationStatus(executor));
        return 0;
      case "prepare": {
        const plan = planDimensionMigration({
          model: values.model ?? "",
          dimensions: Number(values.dimensions),
        });
        await prepareDimensionMigration(plan, executor);
        print({ prepared: plan });
        return 0;
      }
      case "backfill": {
        const outcome = await backfillDimensionMigration({
          executor,
          ...(values["max-usd"] ? { maxUsd: Number(values["max-usd"]) } : {}),
          ...(values["batch-size"]
            ? { batchSize: Number(values["batch-size"]) }
            : {}),
        });
        print(outcome);
        // Not finished: run it again (later, for a capped workspace).
        return outcome.remainingChunks === 0 ? 0 : 2;
      }
      case "index":
        await buildDimensionMigrationIndex(executor);
        print(await dimensionMigrationStatus(executor));
        return 0;
      case "swap":
        print(await swapDimensionMigration(executor));
        return 0;
      case "abort":
        print({ aborted: await abortDimensionMigration(executor) });
        return 0;
      default:
        process.stderr.write(`${USAGE}\n`);
        return 1;
    }
  } finally {
    await executor.$client.end({ timeout: 5 });
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
