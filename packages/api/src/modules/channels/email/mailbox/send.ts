/**
 * Replies from a connected mailbox (issue #523): an inbox backed by a Gmail
 * or Outlook mailbox sends its replies through that mailbox, as the
 * mailbox's own address, with our Message-ID and the thread's In-Reply-To /
 * References, so the reply sits in the owner's Sent folder and threads for
 * the customer. Inboxes without a mailbox keep the platform transport.
 */
import { and, eq } from "@workspace/db";
import { emailMailbox } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { accessTokenFor, clientsFor } from "./clients";
import { isMailboxOAuthEnabled } from "./config";
import { buildReplyMime } from "./mail-api";
import { mailboxProviderError } from "./providers";

import type { EmailSender } from "../outbound";
import type { MailboxRuntime } from "./clients";

/**
 * The sender for an inbox's replies when a mailbox backs it; null when none
 * does, so the caller uses its own transport. A mailbox that cannot send
 * (revoked, or the feature turned off) refuses rather than falling back:
 * the reply would otherwise leave from another address. Disconnecting a
 * mailbox pauses its inbox (service.ts), so its drafts cannot fall back
 * either.
 */
export async function mailboxSenderFor(
  emailChannelId: string,
  runtime: MailboxRuntime = {},
  /** The caller's transaction, so the lookup sees what it holds. */
  executor: Pick<typeof db, "select"> = db,
): Promise<EmailSender | null> {
  const [row] = await executor
    .select()
    .from(emailMailbox)
    .where(and(eq(emailMailbox.emailChannelId, emailChannelId)))
    .limit(1);
  if (!row) return null;
  return async (email) => {
    if (!isMailboxOAuthEnabled() || row.status !== "connected") {
      throw mailboxProviderError("invalid_grant");
    }
    const clients = clientsFor(row, runtime);
    if (!clients) throw mailboxProviderError("http_error");
    const accessToken = await accessTokenFor(row, clients.adapter);
    if (!accessToken) throw mailboxProviderError("invalid_grant");
    await clients.mail.sendMessage(
      accessToken,
      buildReplyMime({
        from: row.accountEmail,
        to: email.to,
        subject: email.subject,
        text: email.text,
        messageId: email.messageId,
        inReplyTo: email.inReplyTo,
        references: email.references,
      }),
      { inReplyTo: email.inReplyTo },
    );
  };
}
