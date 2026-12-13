import { afterAll, describe, expect, it } from "vitest";

import { sql } from "@workspace/db";
import { createDatabase, db, DB_IDLE_TIMEOUT_S } from "@workspace/db/server";

// Own file, not db-pool-timeouts: that suite's idle-in-transaction test leaves
// a callback that writes to its killed connection a second later, which would
// crash this file's longer wait.
const SHORT_MS = 300;

const plain = createDatabase(undefined, { max: 1 });
// postgres.js takes idle_timeout in seconds.
const closer = createDatabase(undefined, {
  max: 1,
  idle_timeout: SHORT_MS / 1000,
});
const observer = createDatabase(undefined, {
  max: 1,
  connection: { statement_timeout: 5_000 },
});

afterAll(async () => {
  await Promise.all([plain, closer, observer].map((d) => d.$client.end()));
});

describe("connection pool idle timeout", () => {
  it("closes idle pool connections after DB_IDLE_TIMEOUT_S by default", () => {
    expect(DB_IDLE_TIMEOUT_S).toBe(20);
    expect(db.$client.options.idle_timeout).toBe(DB_IDLE_TIMEOUT_S);
    expect(plain.$client.options.idle_timeout).toBe(DB_IDLE_TIMEOUT_S);
  });

  it("lets a pool override it and closes the server session once idle", async () => {
    expect(closer.$client.options.idle_timeout).toBe(SHORT_MS / 1000);

    const [row] = await closer.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    const pid = row?.pid;
    expect(pid).toBeTypeOf("number");

    await new Promise((resolve) => setTimeout(resolve, SHORT_MS * 4));

    const [session] = await observer.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = ${pid}`,
    );
    expect(session?.n).toBe(0);
  });
});
