/**
 * Port of Supabase's Supavisor transaction pooler (#135). A connection there
 * is shared per transaction, so prepared statements and session settings sent
 * at connect time do not stick to the client.
 */
export const TRANSACTION_POOLER_PORT = "6543";

interface DatabaseUrlSource {
  DATABASE_URL: string;
  DATABASE_URL_UNPOOLED?: string;
}

interface ConnectionOptions {
  prepare: boolean;
  sendStartupSettings: boolean;
}

/** True for a transaction-mode pooler URL (port 6543 or `pgbouncer=true`). */
export const isTransactionPooler = (url: string): boolean => {
  const parsed = new URL(url);
  return (
    parsed.port === TRANSACTION_POOLER_PORT ||
    parsed.searchParams.get("pgbouncer") === "true"
  );
};

/**
 * postgres.js options a URL needs: no prepared statements and no startup
 * settings behind a transaction pooler (set those on the role instead, see
 * docs/runbooks/supabase-vercel.md).
 */
export const connectionOptions = (url: string): ConnectionOptions => {
  const pooled = isTransactionPooler(url);
  return { prepare: !pooled, sendStartupSettings: !pooled };
};

/**
 * Direct or session URL for migrations and the worker (#135): long sessions,
 * DDL and `SKIP LOCKED` polling. Falls back to DATABASE_URL when unset.
 */
export const unpooledUrl = (source: DatabaseUrlSource): string =>
  source.DATABASE_URL_UNPOOLED || source.DATABASE_URL;
