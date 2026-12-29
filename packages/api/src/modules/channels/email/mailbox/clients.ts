/**
 * Shared plumbing of connected mailboxes (issue #523): provider clients, a
 * usable access token and the per-mailbox lock. Free of the email service
 * (and so of the chat stack), so the worker can renew push without it.
 */
import { eq, sql } from "@workspace/db";
import { emailMailbox } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { NodeEnv } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";

import { env } from "../../../../env";
import { getMailboxOAuthConfig } from "./config";
import { createMailboxMailClient } from "./mail-api";
import { createMailboxAdapter, isMailboxProviderError } from "./providers";
import { ensureFreshMailboxTokens } from "./tokens";

import type { EmailSender } from "../outbound";
import type {
  MailboxOAuthClient,
  MailboxOAuthConfig,
  MailboxProvider,
} from "./config";
import type { MailboxMailClient, MailboxPushTargets } from "./mail-api";
import type { MailboxAdapter } from "./providers";
import type { EmailMailboxRow } from "./service";

/** Provider clients and the background runner; tests pass fixtures. */
export interface MailboxRuntime {
  adapterFor?: (client: MailboxOAuthClient) => MailboxAdapter;
  mailClientFor?: (
    provider: MailboxProvider,
    targets: MailboxPushTargets,
  ) => MailboxMailClient;
  /** Runs post-ack work (fetching mail, AI turns). */
  schedule?: (task: () => Promise<void>) => void;
  /** Once aborted (worker shutdown), no further email is taken in. */
  signal?: AbortSignal;
  send?: EmailSender;
}

export function logFailure(
  error: unknown,
  message: string,
  mailboxId?: string,
) {
  logger.error(
    {
      mailboxId,
      code: isMailboxProviderError(error) ? error.code : undefined,
      status: isMailboxProviderError(error) ? error.status : undefined,
      error: (error as Error)?.name,
    },
    message,
  );
}

export const runDetached = (task: () => Promise<void>) => {
  void task().catch((error: unknown) =>
    logFailure(error, "Mailbox task failed"),
  );
};

export interface Clients {
  config: MailboxOAuthConfig;
  adapter: MailboxAdapter;
  mail: MailboxMailClient;
}

export function clientsFor(
  row: Pick<EmailMailboxRow, "provider">,
  runtime: MailboxRuntime,
): Clients | null {
  const config = getMailboxOAuthConfig();
  const client = config?.clients[row.provider];
  if (!config || !client) return null;
  const adapterFor =
    runtime.adapterFor ??
    runtimeTestOverride?.adapterFor ??
    ((c) => createMailboxAdapter(c));
  const mailClientFor =
    runtime.mailClientFor ??
    runtimeTestOverride?.mailClientFor ??
    ((p, t) => createMailboxMailClient(p, t));
  return {
    config,
    adapter: adapterFor(client),
    mail: mailClientFor(row.provider, {
      gmailTopic: config.push?.gmail?.topic,
      outlookNotificationUrl: config.push?.outlookNotificationUrl,
    }),
  };
}

/**
 * A usable access token, persisting a refresh. A revoked grant disables
 * the mailbox (`token_revoked`) and returns null.
 */
export async function accessTokenFor(
  row: EmailMailboxRow,
  adapter: MailboxAdapter,
): Promise<string | null> {
  try {
    const fresh = await ensureFreshMailboxTokens(row, adapter);
    if (fresh.updated) {
      await db
        .update(emailMailbox)
        .set(fresh.updated)
        .where(eq(emailMailbox.id, row.id));
    }
    return fresh.accessToken;
  } catch (error) {
    if (isMailboxProviderError(error) && error.code === "invalid_grant") {
      await db
        .update(emailMailbox)
        .set({ status: "disabled", disabledReason: "token_revoked" })
        .where(eq(emailMailbox.id, row.id));
      logger.warn({ mailboxId: row.id }, "Mailbox access was revoked");
      return null;
    }
    throw error;
  }
}

/**
 * Lock holders one process runs at once. Each holds one pooled connection
 * (its transaction) while its work takes another, so with the pool's 10
 * this leaves most for the work and for every other request: they can
 * never all be held by locks waiting on each other.
 */
const MAX_LOCK_HOLDERS = 2;
let lockHolders = 0;
const lockWaiters: Array<() => void> = [];

async function acquireLockSlot(): Promise<void> {
  if (lockHolders < MAX_LOCK_HOLDERS) {
    lockHolders += 1;
    return;
  }
  // A releasing holder hands its slot straight to the first waiter.
  await new Promise<void>((resolve) => lockWaiters.push(resolve));
}

function releaseLockSlot(): void {
  const next = lockWaiters.shift();
  if (next) next();
  else lockHolders -= 1;
}

/** Well under the pool's idle-in-transaction timeout (60 s). */
const LOCK_HEARTBEAT_MS = 15_000;

/**
 * One sync or push registration per mailbox at a time, across instances.
 * The work runs on other connections, so the lock's transaction would sit
 * idle and Postgres would end it (and release the lock) after the pool's
 * idle-in-transaction timeout: a heartbeat keeps it busy until the work
 * ends. `idleTimeoutMs` is for tests.
 */
export async function withMailboxLock<T>(
  mailboxId: string,
  work: () => Promise<T>,
  options: { heartbeatMs?: number; idleTimeoutMs?: number } = {},
): Promise<T | null> {
  // Waiting here holds no connection; the transaction opens once a slot is
  // free.
  await acquireLockSlot();
  try {
    return await lockedTransaction(mailboxId, work, options);
  } finally {
    releaseLockSlot();
  }
}

function lockedTransaction<T>(
  mailboxId: string,
  work: () => Promise<T>,
  options: { heartbeatMs?: number; idleTimeoutMs?: number },
): Promise<T | null> {
  return db.transaction(async (tx) => {
    if (options.idleTimeoutMs !== undefined) {
      await tx.execute(
        sql`select set_config('idle_in_transaction_session_timeout', ${String(options.idleTimeoutMs)}, true)`,
      );
    }
    const [lock] = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtext(${`email-mailbox:${mailboxId}`})) as locked`,
    );
    if (!lock?.locked) return null;
    let beat: Promise<unknown> = Promise.resolve();
    const heartbeat = setInterval(() => {
      beat = beat.then(() => tx.execute(sql`select 1`)).catch(() => undefined);
    }, options.heartbeatMs ?? LOCK_HEARTBEAT_MS);
    try {
      return await work();
    } finally {
      clearInterval(heartbeat);
      // The transaction commits only once no heartbeat is in flight.
      await beat;
    }
  });
}

export async function loadMailbox(
  mailboxId: string,
): Promise<EmailMailboxRow | null> {
  const [row] = await db
    .select()
    .from(emailMailbox)
    .where(eq(emailMailbox.id, mailboxId))
    .limit(1);
  return row ?? null;
}

let runtimeTestOverride: MailboxRuntime | null = null;

/**
 * Test hook: provider clients used where no runtime is passed (replies the
 * email service sends). Ignored in production.
 */
export function setMailboxRuntimeForTest(runtime: MailboxRuntime | null): void {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) return;
  runtimeTestOverride = runtime;
}
