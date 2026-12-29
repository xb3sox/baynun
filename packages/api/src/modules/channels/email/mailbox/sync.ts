/**
 * Push for connected mailboxes (issue #523): registering and renewing the
 * Gmail watch / Graph subscription, and turning a verified push into stored
 * email on the mailbox's inbox. From there it is the email channel's flow:
 * conversation threading and the agent's answer, by the inbox's reply mode
 * (a draft for approval, or sent), sent from the mailbox itself (send.ts).
 */
import { and, eq, isNull, or, sql } from "@workspace/db";
import { emailChannel, emailMailbox } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { runEmailAiTurn, storeInboundEmail } from "../service";
import {
  accessTokenFor,
  clientsFor,
  loadMailbox,
  logFailure,
  runDetached,
  withMailboxLock,
} from "./clients";
import { GRAPH_SINCE_PREFIX } from "./mail-api";
import { isMailboxProviderError } from "./providers";
import { verifyGraphClientState } from "./push-auth";
import { dueMailboxes, renewMailboxPush, touch } from "./renewal";
import { disconnectMailbox as deleteMailbox } from "./service";
import { decryptMailboxTokens } from "./tokens";

import type { EmailChannelRow } from "../service";
import type { MailboxRuntime } from "./clients";
import type { MailboxMailClient } from "./mail-api";
import type { GraphNotification } from "./push-auth";
import type { EmailMailboxRow } from "./service";

export type { MailboxRuntime } from "./clients";
export { withMailboxLock } from "./clients";
export { ensureMailboxPush, isMailboxOAuthEnabled } from "./renewal";

const MAX_MESSAGES_PER_SYNC = 50;

/**
 * Worth retrying (5xx, 429, network, or 401: the token expired mid-sync and
 * the next sync refreshes it); anything else is skipped.
 */
function isTransient(error: unknown): boolean {
  if (!isMailboxProviderError(error)) return true;
  if (error.code !== "http_error") return false;
  return (
    error.status === null ||
    error.status === 401 ||
    error.status === 429 ||
    error.status >= 500
  );
}

type IngestOutcome = "stored" | "skipped" | "transient";

/** Fetches, stores and drafts one message; never throws. */
async function ingestOne(
  channel: EmailChannelRow,
  mail: MailboxMailClient,
  accessToken: string,
  id: string,
  mailboxId: string,
  runtime: MailboxRuntime,
): Promise<IngestOutcome> {
  let saved: Awaited<ReturnType<typeof storeInboundEmail>>;
  try {
    const email = await mail.getMessage(accessToken, id);
    // Unusable, a draft, our own sent mail, or the mailbox writing to itself.
    if (!email || email.from === channel.address) return "skipped";
    saved = await storeInboundEmail(channel, email);
  } catch (error) {
    if (isTransient(error)) return "transient";
    // Deleted since, or malformed: one bad message never blocks the rest.
    logFailure(error, "Mailbox message skipped", mailboxId);
    return "skipped";
  }
  if (!saved) return "skipped";
  const stored = saved;
  // The answer runs on its own: its failure never holds the cursor back.
  scheduleMailboxTask(runtime, async () => {
    const pending: Array<Promise<unknown>> = [];
    try {
      await runEmailAiTurn(channel, stored, {
        send: runtime.send,
        waitUntil: (work) => {
          pending.push(work);
        },
      });
    } finally {
      await Promise.allSettled(pending);
    }
  });
  return "stored";
}

/** Gmail ids only move forward (a stale writer never rewinds them). */
async function saveCursor(row: EmailMailboxRow, cursor: string | null) {
  const isGmail = row.provider === "gmail";
  if (isGmail && cursor !== null && !/^\d{1,32}$/.test(cursor)) return;
  await db
    .update(emailMailbox)
    .set({ syncCursor: cursor, updatedAt: new Date() })
    .where(
      and(
        eq(emailMailbox.id, row.id),
        isGmail && cursor !== null
          ? or(
              isNull(emailMailbox.syncCursor),
              sql`${emailMailbox.syncCursor}::numeric < ${cursor}::numeric`,
            )
          : undefined,
      ),
    );
}

/**
 * Syncs a mailbox's INBOX since its cursor: Gmail history, or the Graph
 * delta link. The cursor only moves past messages that were handled; a
 * transient failure or the per-sync cap leaves the rest for the next push
 * or the worker's catch-up pass. `gmailHistoryId` (from a push) starts a
 * Gmail mailbox without a cursor, and restarts one whose history expired.
 */
export async function syncMailbox(
  mailboxId: string,
  runtime: MailboxRuntime = {},
  gmailHistoryId?: string,
): Promise<number> {
  const result = await withMailboxLock(mailboxId, async () => {
    const row = await loadMailbox(mailboxId);
    if (!row || row.status !== "connected") return 0;
    const clients = clientsFor(row, runtime);
    if (!clients) return 0;
    const accessToken = await accessTokenFor(row, clients.adapter);
    if (!accessToken) return 0;
    if (row.provider === "gmail" && !row.syncCursor) {
      if (gmailHistoryId) await saveCursor(row, gmailHistoryId);
      return 0;
    }
    const listed = await clients.mail.listChanges(
      accessToken,
      row.syncCursor,
      row.createdAt,
    );
    if ("expired" in listed) {
      logger.warn({ mailboxId: row.id }, "Mailbox sync cursor expired");
      // Gmail restarts from the push; Graph from a day back (deduped).
      await db
        .update(emailMailbox)
        .set({
          syncCursor:
            row.provider === "gmail"
              ? (gmailHistoryId ?? null)
              : `${GRAPH_SINCE_PREFIX}${new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()}`,
        })
        .where(eq(emailMailbox.id, row.id));
      return 0;
    }
    const [inbox] = await db
      .select()
      .from(emailChannel)
      .where(
        and(
          eq(emailChannel.id, row.emailChannelId),
          eq(emailChannel.workspaceId, row.workspaceId),
        ),
      )
      .limit(1);
    if (!inbox || inbox.status === "disabled") return 0;
    // The inbox's own reply mode: replies go out through the mailbox.
    const channel = inbox;

    let stored = 0;
    let cursor = listed.cursor;
    let handled = 0;
    let lastResumeAt: string | null = null;
    for (const change of listed.changes) {
      if (runtime.signal?.aborted) {
        cursor = change.resumeAt;
        break;
      }
      // The cap only stops between history records (Gmail) or pages
      // (Graph): a stop inside one would replay it forever.
      if (
        handled >= MAX_MESSAGES_PER_SYNC &&
        change.resumeAt !== lastResumeAt
      ) {
        cursor = change.resumeAt;
        break;
      }
      lastResumeAt = change.resumeAt;
      handled += 1;
      const outcome = await ingestOne(
        channel,
        clients.mail,
        accessToken,
        change.id,
        row.id,
        runtime,
      );
      if (outcome === "transient") {
        cursor = change.resumeAt;
        break;
      }
      if (outcome === "stored") stored += 1;
    }
    await saveCursor(row, cursor);
    return stored;
  });
  return result ?? 0;
}

/** A verified Gmail push: syncs the mailbox it names. */
export async function syncGmailMailbox(
  notification: { emailAddress: string; historyId: string },
  runtime: MailboxRuntime = {},
): Promise<number> {
  const [row] = await db
    .select({ id: emailMailbox.id })
    .from(emailMailbox)
    .where(
      and(
        eq(emailMailbox.provider, "gmail"),
        eq(emailMailbox.accountId, notification.emailAddress),
        eq(emailMailbox.status, "connected"),
      ),
    )
    .limit(1);
  if (!row) return 0;
  return syncMailbox(row.id, runtime, notification.historyId);
}

/**
 * Graph notifications checked against their subscription's clientState:
 * how many were authentic, and the connected mailboxes to sync.
 */
export async function verifyGraphNotifications(
  notifications: GraphNotification[],
): Promise<{ authentic: number; mailboxIds: string[] }> {
  let authentic = 0;
  const mailboxIds = new Set<string>();
  for (const notification of notifications) {
    const [row] = await db
      .select()
      .from(emailMailbox)
      .where(
        and(
          eq(emailMailbox.provider, "outlook"),
          eq(emailMailbox.pushSubscriptionId, notification.subscriptionId),
        ),
      )
      .limit(1);
    if (
      !row ||
      !verifyGraphClientState(notification.clientState, row.pushClientStateHash)
    ) {
      continue;
    }
    authentic += 1;
    if (row.status === "connected" && notification.changeType === "created") {
      mailboxIds.add(row.id);
    }
  }
  return { authentic, mailboxIds: [...mailboxIds] };
}

/**
 * Worker pass: renews push expiring within a day (or never started), then
 * syncs a batch of mailboxes, oldest attempt first. That is the durable
 * retry: a push is acked before its sync runs, so mail a failed or capped
 * sync left behind is fetched here even if no more mail arrives.
 *
 * Replies run on `runtime.schedule`: the worker waits for them before it stops.
 */
export async function runMailboxMaintenance(
  options: { workspaceId?: string; now?: Date; batchSize?: number } = {},
  runtime: MailboxRuntime = {},
): Promise<{ renewed: number; failed: number; synced: number }> {
  // Chosen before renewal touches its mailboxes: a mailbox whose renewal
  // keeps failing (push broken) is the one that most needs this poll.
  const catchUp = await dueMailboxes(
    undefined,
    options.workspaceId,
    options.batchSize,
  );
  const renewal = await renewMailboxPush(options, runtime);
  let synced = 0;
  for (const { id } of catchUp) {
    if (runtime.signal?.aborted) break;
    synced += await syncMailbox(id, runtime).catch((error: unknown) => {
      logFailure(error, "Mailbox catch-up sync failed", id);
      return 0;
    });
    await touch(id);
  }
  return { ...renewal, synced };
}

/**
 * Disconnect: best effort stops push and revokes the grant (Google), then
 * deletes the mailbox and its tokens. The inbox and its history stay.
 */
export async function disconnectMailbox(
  workspaceId: string,
  mailboxId: string,
  actor: {
    userId: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
  runtime: MailboxRuntime = {},
): Promise<boolean> {
  const [row] = await db
    .select()
    .from(emailMailbox)
    .where(
      and(
        eq(emailMailbox.id, mailboxId),
        eq(emailMailbox.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!row) return false;
  const clients = clientsFor(row, runtime);
  const tokens = decryptMailboxTokens(row);
  if (clients && tokens) {
    const accessToken = await accessTokenFor(row, clients.adapter).catch(
      () => null,
    );
    if (accessToken) {
      await clients.mail
        .stopPush(accessToken, row.pushSubscriptionId)
        .catch((error: unknown) =>
          logFailure(error, "Mailbox push stop failed", row.id),
        );
    }
    await clients.adapter
      .revoke(tokens.refreshToken)
      .catch((error: unknown) =>
        logFailure(error, "Mailbox grant revoke failed", row.id),
      );
  }
  return deleteMailbox(workspaceId, mailboxId, actor);
}

/** Schedules post-ack work on the runtime's runner. */
export function scheduleMailboxTask(
  runtime: MailboxRuntime,
  task: () => Promise<void>,
): void {
  (runtime.schedule ?? runDetached)(async () => {
    try {
      await task();
    } catch (error) {
      logFailure(error, "Mailbox push processing failed");
    }
  });
}
