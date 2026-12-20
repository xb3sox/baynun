import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { env } from "./env";
import { getDatabaseUrl } from "./region";
import * as schema from "./schema";
import { connectionOptions, unpooledUrl } from "./url";

import type { Region } from "@workspace/shared/schema";

/**
 * Longest a statement waits for a row, table or advisory lock before it
 * fails with SQLSTATE 55P03. Code that needs longer opts in with
 * `SET LOCAL lock_timeout = '...'` inside its transaction.
 */
export const DB_LOCK_TIMEOUT_MS = 10_000;

/**
 * Longest a transaction may sit idle between statements. Postgres then
 * terminates the session (SQLSTATE 25P03), which rolls the transaction back
 * and releases its locks. Network calls inside a transaction are bounded
 * well below this (Moyasar 10 s, Chatwoot 5 s).
 */
export const DB_IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;

/**
 * Seconds a pooled connection may sit unused before the client closes it
 * (postgres.js `idle_timeout`, ported from TurboStarter upstream). Without
 * it idle connections stay open until `max_lifetime`, holding server slots.
 * Only idle pool connections close: a reserved one (a transaction) never does.
 */
export const DB_IDLE_TIMEOUT_S = 20;

type DatabaseOptions = postgres.Options<Record<string, postgres.PostgresType>>;

/**
 * A database handle with its own connection pool. Pool connections close
 * after `DB_IDLE_TIMEOUT_S` unused, and every connection starts with the lock
 * and idle-in-transaction defaults above (sent as startup parameters). A
 * caller's own `idle_timeout` and `connection` values win per key.
 *
 * Behind a transaction pooler (Supabase port 6543, #135) prepared statements
 * are off and no startup settings are sent: the same timeouts are set on the
 * database role instead (docs/runbooks/supabase-vercel.md).
 */
export const createDatabase = (
  url: string = env.DATABASE_URL,
  options?: DatabaseOptions,
) => {
  const { prepare, sendStartupSettings } = connectionOptions(url);
  if (!sendStartupSettings && Object.keys(options?.connection ?? {}).length) {
    throw new Error(
      "Startup settings do not stick behind a transaction pooler: use the session URL (SESSION_DATABASE_URL).",
    );
  }
  const startupSettings = sendStartupSettings
    ? {
        lock_timeout: DB_LOCK_TIMEOUT_MS,
        idle_in_transaction_session_timeout: DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
      }
    : {};
  return drizzle({
    client: postgres(url, {
      idle_timeout: DB_IDLE_TIMEOUT_S,
      prepare,
      ...options,
      connection: { ...startupSettings, ...options?.connection },
    }),
    schema,
    casing: "snake_case",
  });
};

export const db = createDatabase();

/**
 * Direct or session URL (#135): DATABASE_URL_UNPOOLED, else DATABASE_URL.
 * For clients that need a session: LISTEN, or their own startup timeouts.
 */
export const SESSION_DATABASE_URL = unpooledUrl(env);

/** Session client for LISTEN (inbox presence); `db` when there is no pooler. */
export const sessionDb =
  SESSION_DATABASE_URL === env.DATABASE_URL
    ? db
    : createDatabase(SESSION_DATABASE_URL);

type Database = ReturnType<typeof createDatabase>;

const regionDatabases = new Map<Region, Database>();

/**
 * The database client for an organisation's region (#659). `ksa` is the
 * shared `db`; any other region throws until its URL is configured.
 */
export const getDatabase = (region: Region): Database => {
  if (region === "ksa") return db;
  const existing = regionDatabases.get(region);
  if (existing) return existing;
  const database = createDatabase(getDatabaseUrl(region));
  regionDatabases.set(region, database);
  return database;
};
