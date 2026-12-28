import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { and, eq, sql } from "@workspace/db";
import { rateLimitBucket } from "@workspace/db/schema";
import {
  createDatabase,
  db,
  DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  DB_LOCK_TIMEOUT_MS,
  withStatementTimeouts,
} from "@workspace/db/server";

// Dedicated single-connection pools with short timeouts, so a failure here
// cannot hold a lock or a connection that other suites on the shared
// database need. Only this run's own row is ever locked; no table locks.
const RUN_ID = crypto.randomUUID().slice(0, 8);
const ROW = {
  scope: "test:db-pool-timeouts",
  key: `run:${RUN_ID}`,
  windowStartMs: 0,
};
const SHORT_MS = 300;

const holder = createDatabase(undefined, { max: 1 });
const waiter = createDatabase(undefined, {
  max: 1,
  connection: { lock_timeout: SHORT_MS, statement_timeout: 5_000 },
});
const idler = createDatabase(undefined, {
  max: 1,
  connection: { idle_in_transaction_session_timeout: SHORT_MS },
});
const observer = createDatabase(undefined, {
  max: 1,
  connection: { statement_timeout: 5_000 },
});

const rowWhere = and(
  eq(rateLimitBucket.scope, ROW.scope),
  eq(rateLimitBucket.key, ROW.key),
  eq(rateLimitBucket.windowStartMs, ROW.windowStartMs),
);

/** SQLSTATE of a Postgres error, also when drizzle wraps it. */
const sqlState = (error: unknown): string | undefined => {
  const e = error as { code?: unknown; cause?: { code?: unknown } };
  if (typeof e?.code === "string") return e.code;
  if (typeof e?.cause?.code === "string") return e.cause.code;
  return undefined;
};

const settings = async (database: Pick<typeof db, "execute">) => {
  const [row] = await database.execute<{
    lock_ms: string;
    idle_ms: string;
  }>(
    sql`SELECT
      (SELECT setting FROM pg_settings WHERE name = 'lock_timeout') AS lock_ms,
      (SELECT setting FROM pg_settings WHERE name = 'idle_in_transaction_session_timeout') AS idle_ms`,
  );
  return { lockMs: Number(row?.lock_ms), idleMs: Number(row?.idle_ms) };
};

beforeAll(async () => {
  await observer
    .insert(rateLimitBucket)
    .values({
      ...ROW,
      count: 0,
      maxCount: 1,
      // Far future, so the limiter's opportunistic cleanup leaves it alone.
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })
    .onConflictDoNothing();
});

afterAll(async () => {
  await observer.delete(rateLimitBucket).where(rowWhere);
  await Promise.all(
    [holder, waiter, idler, observer].map((d) => d.$client.end()),
  );
});

describe("connection pool timeout defaults", () => {
  it("sets lock_timeout and idle_in_transaction_session_timeout on every pool", async () => {
    const expected = {
      lockMs: DB_LOCK_TIMEOUT_MS,
      idleMs: DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    };
    expect(DB_LOCK_TIMEOUT_MS).toBe(10_000);
    expect(DB_IDLE_IN_TRANSACTION_TIMEOUT_MS).toBe(60_000);
    expect(await settings(db)).toEqual(expected);
    expect(await settings(holder)).toEqual(expected);
  });

  it("keeps a timed transaction's settings to that transaction (#1045)", async () => {
    const inside = await withStatementTimeouts(
      holder,
      { statementMs: 1_000, lockMs: SHORT_MS },
      (tx) => settings(tx),
    );
    expect(inside).toEqual({ lockMs: SHORT_MS, idleMs: 5_000 });
    // The same single connection is back on its defaults.
    expect(await settings(holder)).toEqual({
      lockMs: DB_LOCK_TIMEOUT_MS,
      idleMs: DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    });
  });

  it("keeps the other default when a pool overrides one setting", async () => {
    expect(await settings(waiter)).toEqual({
      lockMs: SHORT_MS,
      idleMs: DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    });
    expect(await settings(idler)).toEqual({
      lockMs: DB_LOCK_TIMEOUT_MS,
      idleMs: SHORT_MS,
    });
  });

  it("fails a write blocked by a held row lock with a lock-timeout error instead of hanging", async () => {
    let outcome: { error: unknown; elapsedMs: number } | undefined;
    await holder.transaction(async (tx) => {
      await tx.select().from(rateLimitBucket).where(rowWhere).for("update");
      const started = performance.now();
      try {
        await waiter
          .update(rateLimitBucket)
          .set({ count: sql`${rateLimitBucket.count} + 1` })
          .where(rowWhere);
        outcome = { error: undefined, elapsedMs: performance.now() - started };
      } catch (error) {
        outcome = { error, elapsedMs: performance.now() - started };
      }
    });

    expect(outcome?.error).toBeDefined();
    // 55P03 lock_not_available: "canceling statement due to lock timeout".
    expect(sqlState(outcome?.error)).toBe("55P03");
    // 55P03 (not 57014 from the waiter's 5 s statement_timeout) proves the
    // lock wait itself was cut off at the bound rather than hanging.
    expect(outcome?.elapsedMs).toBeGreaterThanOrEqual(SHORT_MS - 50);

    // The lock is gone with the holder's transaction: the row is writable.
    const [row] = await waiter
      .update(rateLimitBucket)
      .set({ count: 0 })
      .where(rowWhere)
      .returning({ count: rateLimitBucket.count });
    expect(row?.count).toBe(0);
  });

  it("terminates a connection left idle in a transaction", async () => {
    let pid: number | undefined;
    const run = idler.transaction(async (tx) => {
      const [row] = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      pid = row?.pid;
      await tx.select().from(rateLimitBucket).where(rowWhere).for("update");
      await new Promise((resolve) => setTimeout(resolve, SHORT_MS * 4));
      await tx.execute(sql`SELECT 1`);
    });

    await expect(run).rejects.toBeDefined();
    expect(pid).toBeTypeOf("number");

    const [session] = await observer.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = ${pid}`,
    );
    expect(session?.n).toBe(0);

    // Its row lock was released with the session.
    const [row] = await observer
      .update(rateLimitBucket)
      .set({ count: 0 })
      .where(rowWhere)
      .returning({ count: rateLimitBucket.count });
    expect(row?.count).toBe(0);
  });
});
