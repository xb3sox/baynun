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

import { accessTokenFor, clientsFor, logFailure } from "./clients";
import { isMailboxOAuthEnabled } from "./config";
import { buildReplyMime, isReplyAddress } from "./mail-api";
import { isMailboxProviderError, mailboxProviderError } from "./providers";

import type { EmailSender } from "../outbound";
import type { MailboxRuntime } from "./clients";
import type { EmailMailboxRow } from "./service";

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
    if (!isReplyAddress(email.to)) {
      throw mailboxProviderError("bad_recipient");
    }
    const { mail, accessToken, mime } = await prepareSend(row, email, runtime);
    // From here on a failure may leave the email sent.
    await mail.sendMessage(accessToken, mime, { inReplyTo: email.inReplyTo });
  };
}

/** All a send needs first; any failure here is `not_sent` (or a revocation). */
async function prepareSend(
  row: EmailMailboxRow,
  email: Parameters<EmailSender>[0],
  runtime: MailboxRuntime,
) {
  try {
    const clients = clientsFor(row, runtime);
    if (!clients) throw mailboxProviderError("http_error");
    const accessToken = await accessTokenFor(row, clients.adapter);
    if (!accessToken) throw mailboxProviderError("invalid_grant");
    const mime = buildReplyMime({
      from: row.accountEmail,
      to: email.to,
      subject: email.subject,
      text: email.text,
      messageId: email.messageId,
      attemptId: email.attemptId,
      inReplyTo: email.inReplyTo,
      references: email.references,
    });
    return { mail: clients.mail, accessToken, mime };
  } catch (error) {
    const isProviderError = isMailboxProviderError(error);
    if (isProviderError && error.code === "invalid_grant") throw error;
    logFailure(error, "Mailbox could not be used for a reply", row.id);
    throw mailboxProviderError(
      "not_sent",
      isProviderError ? error.status : null,
    );
  }
}
