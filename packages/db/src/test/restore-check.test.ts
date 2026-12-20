import { sql } from "drizzle-orm";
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
import {
  APPEND_ONLY_TRIGGERS,
  createRestoreCheckDatabase,
  formatRestoreCheckReport,
  listBucketKeys,
  runRestoreCheck,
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
    expect(report.triggers).toHaveLength(APPEND_ONLY_TRIGGERS.length);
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
