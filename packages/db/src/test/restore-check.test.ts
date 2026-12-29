import { sql, TransactionRollbackError } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import path from "path";
import { fileURLToPath } from "url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteObject,
  getUploadUrl,
  listObjects,
} from "@workspace/storage/server";

import { env } from "../env";
import { loadSnapshotIndexes } from "../migration-status";
import {
  createRestoreCheckDatabase,
  formatRestoreCheckReport,
  listBucketKeys,
  runRestoreCheck,
  SCHEMA_TRIGGERS,
} from "../restore-check";
import { createDatabase } from "../server";

/**
 * Issue #703: restore:check on a freshly migrated database of its own (a
 * stand-in for a restored copy) and the local bucket. Nothing here touches
 * the database other tests share.
 */

const RUN_ID = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const DATABASE_NAME = `baynun_restore_check_${RUN_ID}`;
const PREFIX = `restore-check-${RUN_ID}/`;
const PRESENT_KEY = `${PREFIX}sources/present.txt`;
const MISSING_KEY = `${PREFIX}sources/missing.txt`;
const ABANDONED_KEY = `${PREFIX}sources/abandoned.txt`;
const MIGRATIONS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../migrations",
);
const JOURNAL = path.join(MIGRATIONS, "meta/_journal.json");

const databaseUrl = (name: string) => {
  const url = new URL(env.DATABASE_URL);
  url.pathname = `/${name}`;
  return url.toString();
};

const describeOnTable = ({ name, table }: { name: string; table: string }) =>
  `${name} on ${table}`;

describe("restore:check", () => {
  const admin = createDatabase(env.DATABASE_URL, { max: 1 });
  let writer: ReturnType<typeof createDatabase>;
  let reader: ReturnType<typeof createRestoreCheckDatabase>;

  const check = () =>
    runRestoreCheck({
      database: reader,
      listKeys: listBucketKeys,
      journalPath: JOURNAL,
    });

  beforeAll(async () => {
    await admin.execute(sql.raw(`CREATE DATABASE "${DATABASE_NAME}"`));
    writer = createDatabase(databaseUrl(DATABASE_NAME), { max: 1 });
    await migrate(writer, { migrationsFolder: MIGRATIONS });
    reader = createRestoreCheckDatabase(databaseUrl(DATABASE_NAME));

    await writer.execute(sql`
      INSERT INTO organization (id, name, slug, created_at)
      VALUES ('org_rc', 'Restore check', ${`rc-${RUN_ID}`}, now())`);
    await writer.execute(sql`
      INSERT INTO agent (id, workspace_id, name, slug, updated_at)
      VALUES ('agt_rc', 'org_rc', 'Agent', 'agent', now())`);
    await writer.execute(sql`
      INSERT INTO data_source (id, workspace_id, agent_id, type, name, status, storage_path, content_hash, updated_at)
      VALUES ('src_rc', 'org_rc', 'agt_rc', 'file', 'present.txt', 'ready', ${PRESENT_KEY}, 'h', now())`);

    const body = "restore check";
    const { url } = await getUploadUrl({
      path: PRESENT_KEY,
      contentType: "text/plain",
      contentLength: body.length,
    });
    const upload = await fetch(url, {
      method: "PUT",
      headers: { "content-type": "text/plain" },
      body,
    });
    if (!upload.ok) {
      throw new Error(`Upload failed: ${upload.status}`);
    }
  }, 120_000);

  afterAll(async () => {
    await deleteObject({ path: PRESENT_KEY }).catch(() => undefined);
    await writer?.$client.end();
    await reader?.$client.end();
    await admin.execute(
      sql.raw(`DROP DATABASE IF EXISTS "${DATABASE_NAME}" WITH (FORCE)`),
    );
    await admin.$client.end();
  });

  it("passes on a complete restore, read-only", async () => {
    const before = await listObjects({ prefix: PREFIX });

    const report = await check();

    expect(report.pendingMigrations).toEqual([]);
    expect(report.pgvector.problem).toBeNull();
    expect(report.triggers.every((trigger) => trigger.enabled)).toBe(true);
    expect(report.triggers).toHaveLength(SCHEMA_TRIGGERS.length);
    expect(report.indexes.problems).toEqual([]);
    expect(report.indexes.checked).toBeGreaterThan(200);
    expect(report.objects.missing).toEqual([]);
    expect(report.objects.pendingWithoutFile).toEqual([]);
    expect(report.objects.checked).toBe(1);
    const [counts] = await writer.execute<{ organization: string }>(
      sql`SELECT count(*) AS organization FROM organization`,
    );
    expect(report.rowCounts).toEqual({
      organization: Number(counts?.organization),
      tax_invoice: 0,
      audit_event: 0,
      contact: 0,
      conversation: 0,
      message: 0,
      document_chunk: 0,
    });
    expect(report.rowCounts.organization).toBeGreaterThanOrEqual(1);
    expect(report.ok).toBe(true);

    // Read-only: the check's connection refuses writes, and the bucket is
    // as it was.
    await expect(
      reader.execute(sql`DELETE FROM organization WHERE id = 'org_rc'`),
    ).rejects.toMatchObject({ cause: { code: "25006" } }); // read_only_sql_transaction
    expect(await listObjects({ prefix: PREFIX })).toEqual(before);
  });

  it("fails and names every missing object", async () => {
    await writer.execute(sql`
      INSERT INTO data_source (id, workspace_id, agent_id, type, name, status, storage_path, content_hash, updated_at)
      VALUES ('src_rc_missing', 'org_rc', 'agt_rc', 'file', 'missing.txt', 'ready', ${MISSING_KEY}, 'h2', now())`);
    try {
      const report = await check();

      expect(report.objects.checked).toBe(2);
      expect(report.objects.missing).toEqual([MISSING_KEY]);
      expect(report.ok).toBe(false);
    } finally {
      await writer.execute(
        sql`DELETE FROM data_source WHERE id = 'src_rc_missing'`,
      );
    }
  });

  it("only warns about an abandoned pending upload", async () => {
    // The row is written before the browser uploads the file (#703, owner
    // decision): no file for a pending source is a warning, not a failure.
    await writer.execute(sql`
      INSERT INTO data_source (id, workspace_id, agent_id, type, name, status, storage_path, content_hash, updated_at)
      VALUES ('src_rc_abandoned', 'org_rc', 'agt_rc', 'file', 'abandoned.txt', 'pending', ${ABANDONED_KEY}, 'h3', now())`);
    try {
      const report = await check();

      expect(report.objects.checked).toBe(2);
      expect(report.objects.missing).toEqual([]);
      expect(report.objects.pendingWithoutFile).toEqual([ABANDONED_KEY]);
      expect(report.ok).toBe(true);
      expect(formatRestoreCheckReport(report)).toContain(
        `  warning: pending upload without a file: ${ABANDONED_KEY}`,
      );
    } finally {
      await writer.execute(
        sql`DELETE FROM data_source WHERE id = 'src_rc_abandoned'`,
      );
    }
  });

  it("knows every trigger of the schema", async () => {
    const rows = await writer.execute<{ name: string; table: string }>(sql`
      SELECT tgname AS name, relname AS table
      FROM pg_trigger JOIN pg_class ON pg_class.oid = tgrelid
      WHERE NOT tgisinternal`);
    expect(SCHEMA_TRIGGERS.map(describeOnTable).sort()).toEqual(
      Array.from(rows).map(describeOnTable).sort(),
    );
  });

  it("knows every index of the schema", async () => {
    // Fails when a migration makes an index its snapshot does not have.
    const rows = await writer.execute<{ name: string; table: string }>(sql`
      SELECT i.relname AS name, t.relname AS table
      FROM pg_index x
      JOIN pg_class i ON i.oid = x.indexrelid
      JOIN pg_class t ON t.oid = x.indrelid
      WHERE t.relnamespace = 'public'::regnamespace
        AND NOT EXISTS (
          SELECT 1 FROM pg_constraint c
          WHERE c.conindid = x.indexrelid AND c.contype IN ('p', 'u', 'x')
        )`);
    expect(loadSnapshotIndexes(JOURNAL).map(describeOnTable).sort()).toEqual(
      Array.from(rows).map(describeOnTable).sort(),
    );
  });

  /** Runs the check on a damaged copy: the damage is rolled back after. */
  const checkDamaged = async (damage: string) => {
    let report: Awaited<ReturnType<typeof check>> | undefined;
    await writer
      .transaction(async (tx) => {
        await tx.execute(sql.raw(damage));
        report = await runRestoreCheck({
          database: tx,
          listKeys: listBucketKeys,
          journalPath: JOURNAL,
        });
        tx.rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof TransactionRollbackError)) throw error;
      });
    if (!report) throw new Error("The check did not run");
    return report;
  };

  it.each(SCHEMA_TRIGGERS)(
    "fails without the trigger $name",
    async ({ name, table }) => {
      const report = await checkDamaged(`DROP TRIGGER "${name}" ON "${table}"`);
      expect(report.triggers.filter((trigger) => !trigger.enabled)).toEqual([
        { name, table: null, enabled: false },
      ]);
      expect(report.ok).toBe(false);
    },
  );

  it("fails and names a missing or unusable index", async () => {
    const name = "document_chunk_embedding_hnsw_idx";
    const missing = await checkDamaged(`DROP INDEX "${name}"`);
    expect(missing.indexes.problems).toEqual([
      { name, table: "document_chunk", problem: "missing" },
    ]);
    expect(missing.ok).toBe(false);
    expect(formatRestoreCheckReport(missing)).toContain(
      `  missing: ${name} on document_chunk`,
    );

    const invalid = await checkDamaged(
      `UPDATE pg_index SET indisvalid = false WHERE indexrelid = '${name}'::regclass`,
    );
    expect(invalid.indexes.problems).toEqual([
      { name, table: "document_chunk", problem: "invalid" },
    ]);
    expect(invalid.ok).toBe(false);
  });

  it("counts rows and constraints to compare, which it cannot judge", async () => {
    const complete = await check();
    const damaged = await checkDamaged(
      `ALTER TABLE agent DROP CONSTRAINT agent_default_team_workspace_fk`,
    );
    expect(damaged.constraintCounts).toEqual({
      ...complete.constraintCounts,
      foreign: complete.constraintCounts.foreign - 1,
    });
    expect(complete.constraintCounts.primary).toBeGreaterThan(100);

    const lines = formatRestoreCheckReport(complete);
    expect(lines).toContainEqual(
      expect.stringMatching(
        /^constraints: primary=\d+ foreign=\d+ unique=\d+ check=\d+$/,
      ),
    );
    expect(lines).toContainEqual(
      expect.stringMatching(/^rows: .*message=0 document_chunk=0$/),
    );
    expect(lines).toContain(
      "Compare these counts with the source: lost rows or constraints do not fail this check.",
    );
  });

  it("fails on a disabled append-only trigger", async () => {
    await writer.execute(
      sql`ALTER TABLE audit_event DISABLE TRIGGER audit_event_append_only`,
    );
    try {
      const report = await check();

      expect(report.triggers).toContainEqual({
        name: "audit_event_append_only",
        table: "audit_event",
        enabled: false,
      });
      expect(report.ok).toBe(false);
    } finally {
      await writer.execute(
        sql`ALTER TABLE audit_event ENABLE TRIGGER audit_event_append_only`,
      );
    }
  });
});
