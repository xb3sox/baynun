import { sql } from "@workspace/db";
import { createDatabase } from "@workspace/db/server";

/**
 * The 50 Founding-50 seats are one global table, and Vitest runs test files
 * in parallel: a suite that fills or clears it takes this lock first
 * (`beforeAll`) and releases it last (`afterAll`).
 */
export const lockFoundingSeats = async () => {
  const session = createDatabase(process.env.DATABASE_URL, {
    max: 1,
    idle_timeout: 0,
    connection: { lock_timeout: 0 },
  });
  await session.execute(
    sql`select pg_advisory_lock(hashtextextended('test:founding_seat', 0))`,
  );
  // Closing the session releases the lock.
  return () => session.$client.end();
};

/** Another suite may hold the lock for its whole run. */
export const FOUNDING_LOCK_TIMEOUT_MS = 180_000;
