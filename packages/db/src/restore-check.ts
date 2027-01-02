import { sql } from "drizzle-orm";

import { listObjects } from "@workspace/storage/server";

import { getMigrationStatus, loadSnapshotIndexes } from "./migration-status";
import { checkPgvectorVersion } from "./pgvector";
import { createDatabase, SESSION_DATABASE_URL } from "./server";

import type { PgvectorVersionCheck } from "./pgvector";

/**
 * Every trigger of the schema: they keep tax documents and the audit log
 * append-only, the data region fixed (#659), usage (#1034) and WhatsApp fees
 * (#1101) after a delete, start automations and clean up. A restore must bring
 * every one of them back enabled (#703, #1134, go-live G5). A test compares
 * this list with a freshly migrated database.
 */
export const SCHEMA_TRIGGERS = [
  { name: "tax_invoice_append_only", table: "tax_invoice" },
  { name: "tax_invoice_line_append_only", table: "tax_invoice_line" },
  { name: "tax_invoice_line_with_invoice", table: "tax_invoice_line" },
  { name: "tax_credit_note_append_only", table: "tax_credit_note" },
  { name: "audit_event_append_only", table: "audit_event" },
  { name: "organization_region_fixed", table: "organization" },
  { name: "conversation_usage_kept", table: "conversation" },
  { name: "message_usage_kept", table: "message" },
  { name: "conversation_template_sends_kept", table: "conversation" },
  { name: "message_template_sends_kept", table: "message" },
  { name: "ai_cost_event_agent_deleted", table: "agent" },
  { name: "ai_cost_event_late_insert", table: "ai_cost_event" },
  { name: "automation_conversation_created", table: "conversation" },
  { name: "automation_conversation_updated", table: "conversation" },
  { name: "automation_label_added", table: "conversation_label" },
  { name: "automation_message_received", table: "message" },
  {
    name: "delete_customers_on_organization_delete_trigger",
    table: "organization",
  },
  { name: "delete_customers_on_user_delete_trigger", table: "user" },
] as const;

/** Tables whose row counts are compared with the source after a restore. */
export const ROW_COUNT_TABLES = [
  "organization",
  "tax_invoice",
  "audit_event",
  "contact",
  "conversation",
  "message",
  "document_chunk",
] as const;

/**
 * A handle on the restored database that cannot write: every transaction
 * starts read-only, so a statement that would change data fails.
 */
export const createRestoreCheckDatabase = (url?: string) =>
  createDatabase(url ?? SESSION_DATABASE_URL, {
    max: 1,
    connection: { default_transaction_read_only: true },
  });

/**
 * Every key under `prefix` in the `S3_BUCKET` bucket (paged ListObjectsV2;
 * the bucket is only read).
 */
export const listBucketKeys = async (prefix: string): Promise<string[]> =>
  (await listObjects({ prefix })).paths;

/**
 * Checks that a restored database and bucket are usable: no pending
 * migrations, pgvector recent enough, every trigger enabled, every index of
 * the schema usable and every stored object a row references present. Lost
 * rows and constraints are not judged, only counted: compare the counts with
 * the source. Only reads.
 */
export const runRestoreCheck = async ({
  database,
  listKeys,
  journalPath,
}: RestoreCheckDependencies): Promise<RestoreCheckReport> => {
  const { pending } = await getMigrationStatus(database, journalPath);
  const pgvector = await checkPgvectorVersion(database);
  const triggers = await checkTriggers(database);
  const indexes = await checkIndexes(database, journalPath);
  const objects = await checkObjects(database, listKeys);
  const rowCounts = await countRows(database);
  const constraintCounts = await countConstraints(database);

  const ok =
    pending.length === 0 &&
    pgvector.problem === null &&
    triggers.every((trigger) => trigger.enabled) &&
    indexes.problems.length === 0 &&
    objects.missing.length === 0;

  return {
    ok,
    pendingMigrations: pending.map((entry) => entry.tag),
    pgvector,
    triggers,
    indexes,
    objects,
    rowCounts,
    constraintCounts,
  };
};

/** The report as lines for the terminal (no connection details). */
export const formatRestoreCheckReport = (
  report: RestoreCheckReport,
): string[] => {
  const lines = [
    `${mark(report.pendingMigrations.length === 0)} migrations: ${
      report.pendingMigrations.length === 0
        ? "none pending"
        : `pending ${report.pendingMigrations.join(", ")}`
    }`,
    `${mark(report.pgvector.problem === null)} pgvector: ${
      report.pgvector.version ?? "(not installed)"
    } (minimum ${report.pgvector.minimum})`,
  ];
  if (report.pgvector.problem) {
    lines.push(`  ${report.pgvector.problem}`);
  }

  for (const trigger of report.triggers) {
    lines.push(
      `${mark(trigger.enabled)} trigger ${trigger.name}${
        trigger.table ? ` on ${trigger.table}` : ""
      }: ${trigger.table ? (trigger.enabled ? "enabled" : "disabled") : "missing"}`,
    );
  }

  lines.push(
    `${mark(report.indexes.problems.length === 0)} indexes: ${
      report.indexes.checked
    } expected, ${report.indexes.problems.length} missing or invalid`,
  );
  for (const { name, table, problem } of report.indexes.problems) {
    lines.push(`  ${problem}: ${name} on ${table}`);
  }

  lines.push(
    `${mark(report.objects.missing.length === 0)} objects: ${
      report.objects.checked
    } referenced, ${report.objects.missing.length} missing`,
  );
  for (const key of report.objects.missing) {
    lines.push(`  missing: ${key}`);
  }
  for (const key of report.objects.pendingWithoutFile) {
    lines.push(`  warning: pending upload without a file: ${key}`);
  }

  lines.push(
    `rows: ${Object.entries(report.rowCounts)
      .map(([table, count]) => `${table}=${count}`)
      .join(" ")}`,
    `constraints: ${Object.entries(report.constraintCounts)
      .map(([type, count]) => `${type}=${count}`)
      .join(" ")}`,
    "Compare these counts with the source: lost rows or constraints do not fail this check.",
    report.ok ? "restore:check passed" : "restore:check FAILED",
  );
  return lines;
};

const mark = (passed: boolean) => (passed ? "PASS" : "FAIL");

const checkTriggers = async (
  database: Pick<Database, "execute">,
): Promise<TriggerCheck[]> => {
  const rows = await database.execute<{
    name: string;
    table: string;
    enabled: string;
  }>(sql`
    SELECT tgname AS name, relname AS table, tgenabled AS enabled
    FROM pg_trigger
    JOIN pg_class ON pg_class.oid = tgrelid
    WHERE NOT tgisinternal
      AND (tgname, tgrelid) IN (${sql.join(
        SCHEMA_TRIGGERS.map(
          ({ name, table }) => sql`(${name}, to_regclass(${table}))`,
        ),
        sql`, `,
      )})`);
  // Matched on name and table: trigger names are unique per table only.
  const found = new Map(
    Array.from(rows).map((row) => [`${row.name}@${row.table}`, row]),
  );

  return SCHEMA_TRIGGERS.map(({ name, table }) => {
    const row = found.get(`${name}@${table}`);
    // "O" fires in normal sessions, "A" always; "D" is disabled and "R"
    // fires only on a replica.
    return {
      name,
      table: row?.table ?? null,
      enabled: row?.enabled === "O" || row?.enabled === "A",
    };
  });
};

/**
 * Compares the indexes of the newest migration's snapshot with the database.
 * Primary keys and unique constraints are not in it: they are counted
 * instead (`countConstraints`). An index is invalid when building it was interrupted.
 */
const checkIndexes = async (
  database: Pick<Database, "execute">,
  journalPath?: string,
): Promise<IndexCheck> => {
  const expected = loadSnapshotIndexes(journalPath);
  const rows = await database.execute<{
    name: string;
    table: string;
    usable: boolean;
  }>(sql`
    SELECT i.relname AS name, t.relname AS table,
      x.indisvalid AND x.indisready AS usable
    FROM pg_index x
    JOIN pg_class i ON i.oid = x.indexrelid
    JOIN pg_class t ON t.oid = x.indrelid
    WHERE t.relnamespace = 'public'::regnamespace`);
  const found = new Map(
    Array.from(rows).map((row) => [`${row.name}@${row.table}`, row.usable]),
  );
  const problems = expected.flatMap(({ name, table }): IndexProblem[] => {
    // Postgres cuts names to 63 characters.
    const usable = found.get(`${name.slice(0, 63)}@${table}`);
    if (usable) return [];
    return [
      { name, table, problem: usable === undefined ? "missing" : "invalid" },
    ];
  });
  return { checked: expected.length, problems };
};

const checkObjects = async (
  database: Pick<Database, "execute">,
  listKeys: (prefix: string) => Promise<string[]>,
): Promise<ObjectCheck> => {
  // A data_source row is written before the browser uploads its file, so a
  // `pending` source without one is an abandoned upload: a warning, not a
  // failure (owner decision, #703). A key any other row references must exist.
  const rows = await database.execute<{ key: string; pending: boolean }>(sql`
    SELECT key, bool_and(pending) AS pending
    FROM (
      SELECT storage_path AS key, status = 'pending' AS pending
      FROM data_source WHERE storage_path IS NOT NULL
      UNION ALL
      SELECT storage_path AS key, false AS pending
      FROM message_attachment WHERE storage_path IS NOT NULL
    ) referenced
    GROUP BY key`);
  const keys = Array.from(rows, (row) => row.key);
  const pendingKeys = new Set(
    Array.from(rows)
      .filter((row) => row.pending)
      .map((row) => row.key),
  );

  // One paged listing per top-level folder instead of one HEAD per row.
  const prefixes = new Set(
    keys.map(toListPrefix).filter((prefix) => prefix !== null),
  );
  const present = new Set<string>();
  for (const prefix of prefixes) {
    for (const key of await listKeys(prefix)) {
      present.add(key);
    }
  }

  const absent = keys.filter((key) => !present.has(key)).sort();
  return {
    checked: keys.length,
    missing: absent.filter((key) => !pendingKeys.has(key)),
    pendingWithoutFile: absent.filter((key) => pendingKeys.has(key)),
  };
};

const countRows = async (
  database: Pick<Database, "execute">,
): Promise<Record<RowCountTable, number>> => {
  const [row] = await database.execute<Record<RowCountTable, string>>(sql`
    SELECT ${sql.join(
      ROW_COUNT_TABLES.map(
        (table) =>
          sql`(SELECT count(*) FROM ${sql.identifier(table)}) AS ${sql.identifier(table)}`,
      ),
      sql`, `,
    )}`);

  return {
    organization: Number(row?.organization ?? 0),
    tax_invoice: Number(row?.tax_invoice ?? 0),
    audit_event: Number(row?.audit_event ?? 0),
    contact: Number(row?.contact ?? 0),
    conversation: Number(row?.conversation ?? 0),
    message: Number(row?.message ?? 0),
    document_chunk: Number(row?.document_chunk ?? 0),
  };
};

const countConstraints = async (
  database: Pick<Database, "execute">,
): Promise<ConstraintCounts> => {
  const [row] = await database.execute<Record<keyof ConstraintCounts, string>>(
    sql`
      SELECT
        count(*) FILTER (WHERE contype = 'p') AS primary,
        count(*) FILTER (WHERE contype = 'f') AS foreign,
        count(*) FILTER (WHERE contype = 'u') AS unique,
        count(*) FILTER (WHERE contype = 'c') AS check
      FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace`,
  );
  return {
    primary: Number(row?.primary ?? 0),
    foreign: Number(row?.foreign ?? 0),
    unique: Number(row?.unique ?? 0),
    check: Number(row?.check ?? 0),
  };
};

/**
 * The key's top-level folder ("ws_1/" for "ws_1/sources/a.pdf"), or null
 * when it cannot be listed as a folder (no "/", or a ".." the storage layer
 * refuses in a prefix); such a key then counts as missing. The app writes
 * none of these.
 */
const toListPrefix = (key: string): string | null => {
  const slash = key.indexOf("/");
  if (slash <= 0) {
    return null;
  }
  const prefix = key.slice(0, slash + 1);
  return prefix.includes("..") || prefix.includes("\\") ? null : prefix;
};

type Database = ReturnType<typeof createDatabase>;

type RowCountTable = (typeof ROW_COUNT_TABLES)[number];

export interface RestoreCheckDependencies {
  database: Pick<Database, "execute">;
  /** Every key under a prefix ending in "/". */
  listKeys: (prefix: string) => Promise<string[]>;
  journalPath?: string;
}

export interface TriggerCheck {
  name: string;
  /** Null when the trigger does not exist. */
  table: string | null;
  enabled: boolean;
}

export interface IndexProblem {
  name: string;
  table: string;
  problem: "missing" | "invalid";
}

export interface IndexCheck {
  /** Indexes the schema has. */
  checked: number;
  problems: IndexProblem[];
}

export interface ObjectCheck {
  /** Distinct referenced keys. */
  checked: number;
  /** Absent keys of completed sources and attachments: the check fails. */
  missing: string[];
  /** Absent keys only `pending` sources reference (abandoned uploads): warnings. */
  pendingWithoutFile: string[];
}

export interface ConstraintCounts {
  primary: number;
  foreign: number;
  unique: number;
  check: number;
}

export interface RestoreCheckReport {
  ok: boolean;
  pendingMigrations: string[];
  pgvector: PgvectorVersionCheck;
  triggers: TriggerCheck[];
  indexes: IndexCheck;
  objects: ObjectCheck;
  rowCounts: Record<RowCountTable, number>;
  constraintCounts: ConstraintCounts;
}
