/**
 * Push renewal for connected mailboxes (issue #523): starting and renewing
 * the Gmail watch / Graph subscription. The worker's entry point: it never
 * imports the email service, so the worker bundle stays free of the chat
 * stack.
 */
import { and, asc, eq, isNull, lt, or } from "@workspace/db";
import { emailMailbox } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  accessTokenFor,
  clientsFor,
  loadMailbox,
  logFailure,
  withMailboxLock,
} from "./clients";
import { hashGraphClientState } from "./push-auth";

import type { MailboxRuntime } from "./clients";
import type { SQL } from "@workspace/db";

/** Renew push this long before it expires. */
const RENEW_AHEAD_MS = 24 * 60 * 60 * 1000;
const MAINTENANCE_BATCH = 50;

/** Starts or renews the mailbox's push; stores what the provider returned. */
export async function ensureMailboxPush(
  mailboxId: string,
  runtime: MailboxRuntime = {},
): Promise<boolean> {
  const result = await withMailboxLock(mailboxId, async () => {
    const row = await loadMailbox(mailboxId);
    if (!row || row.status !== "connected") return false;
    const clients = clientsFor(row, runtime);
    if (!clients) return false;
    if (row.provider === "gmail" && !clients.config.push?.gmail) return false;
    const accessToken = await accessTokenFor(row, clients.adapter);
    if (!accessToken) return false;
    const registration = await clients.mail.startPush(
      accessToken,
      row.pushSubscriptionId,
    );
    await db
      .update(emailMailbox)
      .set({
        pushSubscriptionId: registration.subscriptionId,
        pushExpiresAt: registration.expiresAt,
        ...(registration.clientState
          ? {
              pushClientStateHash: hashGraphClientState(
                registration.clientState,
              ),
            }
          : {}),
      })
      .where(eq(emailMailbox.id, row.id));
    // Only a mailbox without a cursor takes the watch's (no mail skipped).
    if (registration.cursor) {
      await db
        .update(emailMailbox)
        .set({ syncCursor: registration.cursor })
        .where(
          and(eq(emailMailbox.id, row.id), isNull(emailMailbox.syncCursor)),
        );
    }
    return true;
  });
  return result ?? false;
}

export { isMailboxOAuthEnabled } from "./config";

/** Attempted longest ago first, so failing mailboxes never starve others. */
export function dueMailboxes(
  where: SQL | undefined,
  workspaceId?: string,
  limit: number = MAINTENANCE_BATCH,
) {
  return db
    .select({ id: emailMailbox.id })
    .from(emailMailbox)
    .where(
      and(
        eq(emailMailbox.status, "connected"),
        where,
        workspaceId ? eq(emailMailbox.workspaceId, workspaceId) : undefined,
      ),
    )
    .orderBy(asc(emailMailbox.updatedAt))
    .limit(limit);
}

export async function touch(mailboxId: string) {
  await db
    .update(emailMailbox)
    .set({ updatedAt: new Date() })
    .where(eq(emailMailbox.id, mailboxId));
}

/**
 * Worker pass: renews push expiring within a day (or never started). Mail
 * a failed push missed is not lost: the next push syncs from the cursor
 * (Gmail history id, Graph delta link), which only moved past handled mail.
 */
export async function renewMailboxPush(
  options: { workspaceId?: string; now?: Date; batchSize?: number } = {},
  runtime: MailboxRuntime = {},
): Promise<{ renewed: number; failed: number }> {
  const now = options.now ?? new Date();
  const expiring = await dueMailboxes(
    or(
      isNull(emailMailbox.pushExpiresAt),
      lt(emailMailbox.pushExpiresAt, new Date(now.getTime() + RENEW_AHEAD_MS)),
    ),
    options.workspaceId,
    options.batchSize,
  );
  let renewed = 0;
  let failed = 0;
  for (const { id } of expiring) {
    const ok = await ensureMailboxPush(id, runtime).catch((error: unknown) => {
      logFailure(error, "Mailbox push renewal failed", id);
      return false;
    });
    if (ok) renewed += 1;
    else failed += 1;
    await touch(id);
  }
  return { renewed, failed };
}
