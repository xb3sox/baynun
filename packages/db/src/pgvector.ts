import { sql } from "drizzle-orm";

import type { createDatabase } from "./server";

/**
 * Oldest pgvector release Baynun runs on. Retrieval sets `hnsw.iterative_scan`
 * per query (`packages/api/src/modules/knowledge/vector-store.ts`), which
 * pgvector added in 0.8.0: an older server rejects it, so every
 * knowledge-backed chat turn fails with a 500 (#463).
 */
export const MIN_PGVECTOR_VERSION = "0.8.0";

const VERSION_PATTERN = /^(\d+)\.(\d+)(?:\.(\d+))?/;

/**
 * Whether `version` (an `extversion` such as `0.8.1`) is at least `minimum`,
 * compared numerically part by part. A version that does not parse is not
 * supported.
 */
export const isPgvectorVersionSupported = (
  version: string,
  minimum: string = MIN_PGVECTOR_VERSION,
): boolean => {
  const actual = parseVersion(version);
  const required = parseVersion(minimum);
  if (!actual || !required) {
    return false;
  }

  for (const [index, part] of actual.entries()) {
    const other = required[index] ?? 0;
    if (part !== other) {
      return part > other;
    }
  }
  return true;
};

/**
 * What is wrong with the installed pgvector and how to fix it, or null when
 * it is recent enough. `version` is null when the extension is not installed.
 */
export const describePgvectorProblem = (
  version: string | null,
  minimum: string = MIN_PGVECTOR_VERSION,
): string | null => {
  if (version === null) {
    return `pgvector is not installed in this database (no "vector" row in pg_extension). Baynun needs pgvector ${minimum} or later: run db:migrate (migration 0016 creates the extension; on a managed database an administrator may first need to run CREATE EXTENSION vector;).`;
  }
  if (isPgvectorVersionSupported(version, minimum)) {
    return null;
  }
  return `pgvector ${version} is too old: Baynun needs pgvector ${minimum} or later (retrieval sets hnsw.iterative_scan), otherwise every knowledge-backed chat turn fails. Upgrade pgvector on the database server, then run ALTER EXTENSION vector UPDATE; in this database.`;
};

/**
 * Reads the installed pgvector version (`extversion` in `pg_extension`) and
 * compares it with the minimum. Used by `db:status` and the worker start to
 * fail fast on a server that is too old.
 */
export const checkPgvectorVersion = async (
  database: Pick<Database, "execute">,
  minimum: string = MIN_PGVECTOR_VERSION,
): Promise<PgvectorVersionCheck> => {
  const [row] = await database.execute<{ extversion: string }>(
    sql`SELECT extversion FROM pg_extension WHERE extname = 'vector'`,
  );
  const version = row?.extversion ?? null;
  return {
    version,
    minimum,
    problem: describePgvectorProblem(version, minimum),
  };
};

const parseVersion = (version: string): number[] | null => {
  const match = VERSION_PATTERN.exec(version.trim());
  if (!match) {
    return null;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
};

type Database = ReturnType<typeof createDatabase>;

export interface PgvectorVersionCheck {
  /** Installed `extversion`, or null when the extension is not installed. */
  version: string | null;
  minimum: string;
  /** Null when the version is supported; otherwise what to fix. */
  problem: string | null;
}
