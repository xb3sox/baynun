import { sql } from "drizzle-orm";
import fs from "fs";
import path from "path";

import type { createDatabase } from "./server";

/**
 * The migrations journal, relative to the working directory (`packages/db`,
 * also the migrate image's WORKDIR).
 */
export const DEFAULT_JOURNAL_PATH = path.resolve(
  "migrations/meta/_journal.json",
);

/** Journal entries, oldest first. */
export const loadJournalEntries = (
  journalPath: string = DEFAULT_JOURNAL_PATH,
): JournalEntry[] => {
  if (!fs.existsSync(journalPath)) {
    throw new Error(`Migrations journal not found at ${journalPath}`);
  }

  const parsed = JSON.parse(fs.readFileSync(journalPath, "utf-8")) as {
    entries?: JournalEntry[];
  };

  return [...(parsed.entries ?? [])].sort((a, b) => a.idx - b.idx);
};

/**
 * Which journal migrations the database has applied (matched on drizzle's
 * `created_at`, the journal's `when`) and which are pending. Used by
 * `db:status` and `restore:check`.
 */
export const getMigrationStatus = async (
  database: Pick<Database, "execute">,
  journalPath: string = DEFAULT_JOURNAL_PATH,
): Promise<MigrationStatus> => {
  const entries = loadJournalEntries(journalPath);
  const result = await database.execute(
    sql`SELECT created_at FROM "drizzle"."__drizzle_migrations" ORDER BY created_at`,
  );
  const appliedTimestamps = new Set(
    Array.from(result)
      .map((row) => toTimestamp((row as { created_at?: unknown }).created_at))
      .filter((timestamp): timestamp is number => timestamp !== null),
  );

  return {
    applied: entries.filter((entry) => appliedTimestamps.has(entry.when)),
    pending: entries.filter((entry) => !appliedTimestamps.has(entry.when)),
  };
};

/** The indexes of the schema as the newest migration leaves it. */
export const loadSnapshotIndexes = (
  journalPath: string = DEFAULT_JOURNAL_PATH,
): SnapshotIndex[] => {
  const newest = loadJournalEntries(journalPath).at(-1);
  if (!newest) {
    throw new Error(`No migrations in ${journalPath}`);
  }
  const snapshotPath = path.join(
    path.dirname(journalPath),
    `${newest.tag.split("_")[0]}_snapshot.json`,
  );
  const { tables } = JSON.parse(fs.readFileSync(snapshotPath, "utf-8")) as {
    tables: Record<string, { name: string; indexes: Record<string, unknown> }>;
  };
  return Object.values(tables).flatMap((table) =>
    Object.keys(table.indexes).map((name) => ({ name, table: table.name })),
  );
};

const toTimestamp = (value: unknown): number | null => {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  return null;
};

type Database = ReturnType<typeof createDatabase>;

export interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

export interface MigrationStatus {
  applied: JournalEntry[];
  pending: JournalEntry[];
}

export interface SnapshotIndex {
  name: string;
  table: string;
}
