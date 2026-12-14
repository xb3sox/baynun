import { and, eq, sql, TransactionRollbackError } from "drizzle-orm";

import { logger } from "@workspace/shared/logger";

import { rateLimitBucket } from "./schema";
import { createDatabase } from "./server";

export type RateLimitDatabase = ReturnType<typeof createDatabase>;

/** Upper bound for one limiter round trip, server side and client side. */
export const RATE_LIMIT_STORE_TIMEOUT_MS = 1000;

/**
 * Dedicated small pool for limiter writes. A stalled limiter cannot take
 * connections from application queries, and Postgres cancels any limiter
 * statement (or lock wait) that outlives the deadline, so a timed-out write
 * does not keep running.
 */
export const rateLimitDb = createDatabase(undefined, {
  max: 5,
  connection: {
    statement_timeout: RATE_LIMIT_STORE_TIMEOUT_MS,
    lock_timeout: RATE_LIMIT_STORE_TIMEOUT_MS,
  },
});

/**
 * Rejects when `promise` has not settled in time. Covers waiting for a pool
 * connection, which the server-side statement timeout cannot see.
 */
export function withRateLimitTimeout<T>(
  promise: Promise<T>,
  timeoutMs = RATE_LIMIT_STORE_TIMEOUT_MS + 500,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Rate-limit store timed out")),
      timeoutMs,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export interface RateLimitBucketInput {
  scope: string;
  key: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitBucketState extends RateLimitBucketInput {
  allowed: boolean;
  /** Count in the current window after this request (limit when denied). */
  count: number;
  resetAtMs: number;
}

/**
 * Chance that a write also prunes expired rows, in bounded batches. A write
 * adds at most a few rows while a sweep removes up to CLEANUP_BATCH_SIZE, so
 * the table cannot grow without bound while it is in use. SKIP LOCKED lets
 * sweeps on different replicas run side by side without contending.
 */
const CLEANUP_PROBABILITY = 0.01;
const CLEANUP_BATCH_SIZE = 1000;
// Window math uses app clocks, cleanup the Postgres clock: the grace period
// keeps clock skew between replicas from pruning a still-active bucket.
const CLEANUP_GRACE = sql`interval '5 minutes'`;

/**
 * Records one hit in every bucket, all or nothing, using fixed windows.
 * Fixed windows can admit up to twice a limit across a window boundary; that
 * is the accepted cost of a single-statement shared counter.
 *
 * Each bucket is a single atomic `INSERT ... ON CONFLICT DO UPDATE ... WHERE
 * count < max_count RETURNING`, so concurrent requests on any number of app
 * instances can never push a bucket past its limit. When several buckets are
 * given they run in one transaction (locked in a stable order); if any bucket
 * is full the transaction rolls back, so a denied request consumes nothing.
 */
export async function consumeRateLimitBuckets(
  database: RateLimitDatabase,
  buckets: RateLimitBucketInput[],
  nowMs = Date.now(),
  options: { cleanupProbability?: number } = {},
): Promise<RateLimitBucketState[]> {
  const windowStarts = buckets.map(
    (bucket) => Math.floor(nowMs / bucket.windowMs) * bucket.windowMs,
  );
  const states = buckets.map<RateLimitBucketState>((bucket, i) => ({
    ...bucket,
    allowed: false,
    count: bucket.limit,
    resetAtMs: (windowStarts[i] ?? nowMs) + bucket.windowMs,
  }));

  if (buckets.length === 0 || buckets.some((bucket) => bucket.limit < 1)) {
    return states;
  }

  const rows = buckets
    .map((bucket, i) => {
      const windowStartMs = windowStarts[i] ?? nowMs;
      return {
        scope: bucket.scope,
        key: bucket.key,
        windowStartMs,
        count: 1,
        maxCount: bucket.limit,
        expiresAt: new Date(windowStartMs + bucket.windowMs),
      };
    })
    .sort(
      (a, b) =>
        a.scope.localeCompare(b.scope) ||
        a.key.localeCompare(b.key) ||
        a.windowStartMs - b.windowStartMs,
    );

  const upsert = (executor: Pick<RateLimitDatabase, "insert">) =>
    executor
      .insert(rateLimitBucket)
      .values(rows)
      .onConflictDoUpdate({
        target: [
          rateLimitBucket.scope,
          rateLimitBucket.key,
          rateLimitBucket.windowStartMs,
        ],
        set: {
          count: sql`${rateLimitBucket.count} + 1`,
          maxCount: sql`excluded.max_count`,
        },
        setWhere: sql`${rateLimitBucket.count} < excluded.max_count`,
      })
      .returning({
        scope: rateLimitBucket.scope,
        key: rateLimitBucket.key,
        count: rateLimitBucket.count,
      });

  let returned: Awaited<ReturnType<typeof upsert>> = [];
  if (rows.length === 1) {
    returned = await upsert(database);
  } else {
    try {
      await database.transaction(async (tx) => {
        returned = await upsert(tx);
        if (returned.length < rows.length) {
          tx.rollback();
        }
      });
    } catch (error) {
      if (!(error instanceof TransactionRollbackError)) {
        throw error;
      }
    }
  }

  for (const state of states) {
    const hit = returned.find(
      (row) => row.scope === state.scope && row.key === state.key,
    );
    if (hit) {
      state.allowed = true;
      state.count = hit.count;
    }
  }

  const cleanupProbability = options.cleanupProbability ?? CLEANUP_PROBABILITY;
  if (Math.random() < cleanupProbability) {
    void database
      .execute(
        sql`DELETE FROM ${rateLimitBucket} WHERE ctid IN (
          SELECT ctid FROM ${rateLimitBucket}
          WHERE ${rateLimitBucket.expiresAt} < now() - ${CLEANUP_GRACE}
          LIMIT ${CLEANUP_BATCH_SIZE}
          FOR UPDATE SKIP LOCKED
        )`,
      )
      .catch((error: unknown) => {
        logger.warn("Failed to prune expired rate-limit buckets", error);
      });
  }

  return states;
}

/**
 * Reads buckets without recording a hit: `allowed` says whether one more hit
 * would fit. For a guard that must run before the request is known to count
 * (failed API-key attempts are only charged once the key is rejected).
 */
export async function peekRateLimitBuckets(
  database: RateLimitDatabase,
  buckets: RateLimitBucketInput[],
  nowMs = Date.now(),
): Promise<RateLimitBucketState[]> {
  return Promise.all(
    buckets.map(async (bucket) => {
      const windowStartMs =
        Math.floor(nowMs / bucket.windowMs) * bucket.windowMs;
      const [row] = await database
        .select({ count: rateLimitBucket.count })
        .from(rateLimitBucket)
        .where(
          and(
            eq(rateLimitBucket.scope, bucket.scope),
            eq(rateLimitBucket.key, bucket.key),
            eq(rateLimitBucket.windowStartMs, windowStartMs),
          ),
        )
        .limit(1);
      const count = row?.count ?? 0;
      return {
        ...bucket,
        allowed: count < bucket.limit,
        count,
        resetAtMs: windowStartMs + bucket.windowMs,
      };
    }),
  );
}
