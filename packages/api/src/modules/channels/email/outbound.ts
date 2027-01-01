/**
 * Emails a stored reply: the claim, headers and record every email reply
 * shares, and the staff replies' outbox.
 *
 * An AI draft goes out through `sendEmailReply` (service.ts) once approved,
 * and through the outbox when staff send a failed one again (issue #1093).
 * A staff reply is stored `pending` with its email envelope
 * (`metadata.email`, state `draft` until it is claimed) and sent once its
 * transaction commits, or by the worker's sweep when that send never ran. It
 * is settled `sent`, or `failed` with `metadata.deliveryError`, the shape the
 * inbox shows and retries. Mail has no idempotency key, so a send whose
 * outcome is unknown is never re-sent automatically: it fails as
 * `delivery_unconfirmed` for staff to decide, and keeps its Message-ID.
 *
 * Free of the chat stack: the worker loads this file.
 */
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  or,
  sql,
} from "@workspace/db";
import {
  conversation,
  dbClockUtc,
  emailChannel,
  message,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { sendRawEmail } from "@workspace/email/server";
import { logger } from "@workspace/shared/logger";
import { generateId } from "@workspace/shared/utils";

import { clearAnsweredAlerts } from "../../inbox/alerts";
import { mergedThreadIds } from "../../inbox/merged-threads";
import { isMailboxProviderError } from "./mailbox/providers";
import { mailboxSenderFor } from "./mailbox/send";
import { replySubject } from "./parse";

import type { AuditTx } from "../../audit/service";
import type { InboundEmail } from "./parse";

/** What a stored reply knows about its email (in `message.metadata.email`). */
export interface EmailReplyMetadata {
  state: "draft" | "sending" | "sent";
  channelId: string;
  to: string;
  subject: string;
  inReplyTo: string | null;
  references: string[];
  messageId?: string;
  approvedBy?: string;
  sentAt?: string;
  /** The claim, on the database clock. */
  sendingAt?: string;
  lastError?: string;
  /** Staff re-sent it after a send nobody confirmed. */
  mayHaveArrived?: boolean;
  /** The send this is about; its retries share the Message-ID. */
  attemptId?: string;
  /** Message-IDs of the bounce notices that failed it. */
  bounceIds?: string[];
  /** The last of them, on replies stored before `bounceIds`. */
  bounceId?: string;
}

export interface EmailSender {
  (email: {
    to: string;
    subject: string;
    text: string;
    messageId: string;
    /** Tells apart the sends of one Message-ID (mailboxes only). */
    attemptId?: string;
    inReplyTo?: string;
    references?: string[];
    replyTo: string;
  }): Promise<void>;
}

const defaultSender: EmailSender = (email) => sendRawEmail(email);

/** A claim older than this belongs to a send that died midway. */
const STALE_CLAIM_MS = 5 * 60 * 1000;
/** Pending replies older than this with no send are the sweep's. */
const SWEEP_UNCLAIMED_AFTER_MS = 30 * 1000;
const SWEEP_BATCH = 50;
const MAX_REPLIES_PER_PUSH = 20;
const MAX_BOUNCE_IDS = 50;

/** Provider id of an email in one inbox: Message-IDs are not unique globally. */
export function emailProviderKey(channelId: string, messageId: string): string {
  return `email:${channelId}:${messageId}`;
}

/** A new Message-ID on the support address's domain. */
export function newMessageId(supportAddress: string): string {
  const domain = supportAddress.split("@")[1] ?? "localhost";
  return `<${generateId()}@${domain}>`;
}

/** The envelope of a reply that answers `email`. */
export function replyEnvelope(
  channelId: string,
  email: Pick<InboundEmail, "from" | "subject" | "messageId" | "references">,
): EmailReplyMetadata {
  return {
    state: "draft",
    channelId,
    to: email.from,
    subject: replySubject(email.subject),
    inReplyTo: email.messageId,
    references: [...email.references, email.messageId].slice(-50),
  };
}

/**
 * The envelope of a staff reply: it answers the customer's newest email of
 * the thread staff see, merged email conversations included (an
 * auto-responder's only when there is no other). Null when it holds no email.
 */
export async function staffReplyEnvelope(
  executor: AuditTx | typeof db,
  workspaceId: string,
  conversationId: string,
): Promise<EmailReplyMetadata | null> {
  const threadIds = await mergedThreadIds(
    executor,
    workspaceId,
    conversationId,
  );
  const [row] = await executor
    .select({ metadata: message.metadata })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        inArray(message.conversationId, threadIds),
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.channel, "email"),
        eq(message.senderType, "visitor"),
        sql`${message.metadata} -> 'email' ->> 'messageId' is not null`,
      ),
    )
    .orderBy(
      sql`coalesce(${message.metadata} -> 'email' ->> 'autoSubmitted', 'false') = 'true'`,
      desc(message.createdAt),
      desc(message.id),
    )
    .limit(1);
  const email = row?.metadata?.email as
    | (Pick<InboundEmail, "from" | "subject" | "messageId" | "references"> & {
        channelId: string;
      })
    | undefined;
  return email ? replyEnvelope(email.channelId, email) : null;
}

export interface ClaimedEmailReply {
  ok: true;
  id: string;
  content: string;
  /** As claimed. */
  meta: EmailReplyMetadata;
  emailMessageId: string;
  replyTo: string;
  mailboxSender: EmailSender | null;
  /** The claim's stamp. */
  sendingAt: string | undefined;
}

export interface UnclaimedEmailReply {
  ok: false;
  reason: "not_found" | "channel_disabled" | "not_pending";
}

/**
 * Claims one stored reply for sending (`draft` → `sending`), so whoever else
 * tries sends nothing. An approval names its approver. A reply keeps one
 * Message-ID across retries, stored before the send so the customer's answer
 * finds the thread even if recording `sent` is lost.
 */
export async function claimEmailReply(input: {
  workspaceId: string;
  messageId: string;
  senderType: "agent" | "human";
  /** Staff-edited text; the stored text is sent as is otherwise. */
  content?: string;
  approvedBy?: string;
  /** Runs in the claim's transaction, before the claim; throws to refuse. */
  beforeClaim?: (tx: AuditTx, conversationId: string) => Promise<void>;
}): Promise<ClaimedEmailReply | UnclaimedEmailReply> {
  const [row] = await db
    .select({
      id: message.id,
      conversationId: message.conversationId,
      content: message.content,
      metadata: message.metadata,
      channelAddress: emailChannel.address,
      channelStatus: emailChannel.status,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .innerJoin(
      emailChannel,
      and(
        eq(emailChannel.workspaceId, conversation.workspaceId),
        sql`${emailChannel.id} = ${message.metadata} -> 'email' ->> 'channelId'`,
      ),
    )
    .where(
      and(
        eq(message.id, input.messageId),
        eq(conversation.workspaceId, input.workspaceId),
        eq(message.senderType, input.senderType),
        eq(message.deliveryStatus, "pending"),
      ),
    )
    .limit(1);
  const meta = row?.metadata?.email as EmailReplyMetadata | undefined;
  if (!row || !meta) return { ok: false, reason: "not_found" };
  if (row.channelStatus === "disabled") {
    return { ok: false, reason: "channel_disabled" };
  }

  const content = input.content?.trim() || row.content;
  const emailMessageId = meta.messageId ?? newMessageId(row.channelAddress);
  const approvedBy = input.approvedBy;
  const claim = sql`${JSON.stringify({
    state: "sending",
    messageId: emailMessageId,
    attemptId: generateId(),
    ...(approvedBy ? { approvedBy } : {}),
  })}::jsonb || jsonb_build_object('sendingAt', clock_timestamp())`;
  return db.transaction(async (tx) => {
    // The inbox, held until the claim commits: a mailbox disconnect (which
    // pauses the inbox) runs wholly before or after this, so the sender is
    // never chosen from a half-disconnected inbox (#523).
    const [channelNow] = await tx
      .select({ status: emailChannel.status })
      .from(emailChannel)
      .where(eq(emailChannel.id, meta.channelId))
      .for("share");
    if (!channelNow || channelNow.status === "disabled") {
      return { ok: false, reason: "channel_disabled" } as const;
    }
    // A connected Gmail / Outlook mailbox sends as itself.
    const mailboxSender = await mailboxSenderFor(meta.channelId, {}, tx);
    await input.beforeClaim?.(tx, row.conversationId);
    const [claimed] = await tx
      .update(message)
      .set({
        content,
        providerMessageId: emailProviderKey(meta.channelId, emailMessageId),
        metadata: sql`jsonb_set(${message.metadata}, '{email}', ${message.metadata} -> 'email' || ${claim})`,
      })
      .where(
        and(
          eq(message.id, row.id),
          eq(message.deliveryStatus, "pending"),
          sql`${message.metadata} -> 'email' ->> 'state' = 'draft'`,
        ),
      )
      .returning({ metadata: message.metadata });
    if (!claimed) return { ok: false, reason: "not_pending" } as const;
    // An approval is the approver's reply.
    if (approvedBy) {
      await clearAnsweredAlerts(tx, {
        workspaceId: input.workspaceId,
        conversationId: row.conversationId,
        userId: approvedBy,
      });
    }
    const claimedMeta = claimed.metadata?.email as
      | EmailReplyMetadata
      | undefined;
    return {
      ok: true,
      id: row.id,
      content,
      meta: claimedMeta ?? meta,
      emailMessageId,
      replyTo: row.channelAddress,
      mailboxSender,
      sendingAt: claimedMeta?.sendingAt,
    } as const;
  });
}

/** Sends a claimed reply with its threading headers. Throws when refused. */
export async function transmitEmailReply(
  { meta, ...claimed }: ClaimedEmailReply,
  fallback: EmailSender = defaultSender,
): Promise<void> {
  const send = claimed.mailboxSender ?? fallback;
  await send({
    to: meta.to,
    subject: meta.subject,
    text: claimed.content,
    messageId: claimed.emailMessageId,
    attemptId: meta.attemptId,
    inReplyTo: meta.inReplyTo ?? undefined,
    references: meta.references.length > 0 ? meta.references : undefined,
    replyTo: claimed.replyTo,
  });
}

/** Records a transmitted reply as `sent`, unless it came back meanwhile. */
export async function recordEmailReplySent(
  { id, meta, emailMessageId }: ClaimedEmailReply,
  approvedBy?: string,
): Promise<void> {
  const sent: EmailReplyMetadata = {
    ...meta,
    state: "sent",
    messageId: emailMessageId,
    sentAt: new Date().toISOString(),
    ...(approvedBy ? { approvedBy } : {}),
  };
  delete sent.lastError;
  delete sent.sendingAt;
  await db
    .update(message)
    .set({
      deliveryStatus: "sent",
      // The customer's answer threads back through this id.
      providerMessageId: emailProviderKey(meta.channelId, emailMessageId),
      // It went out, even if the sweep gave this send up meanwhile.
      metadata: sql`(coalesce(${message.metadata}, '{}'::jsonb) - 'deliveryError') || ${JSON.stringify({ email: sent })}::jsonb`,
    })
    .where(
      and(
        eq(message.id, id),
        // A newer claim or a bounce received while sending takes precedence.
        sql`${message.metadata} #>> '{email,attemptId}' = ${meta.attemptId}`,
        sql`coalesce(${message.metadata} #> '{email,bounceIds}', '[]'::jsonb) = ${JSON.stringify(meta.bounceIds ?? [])}::jsonb`,
      ),
    );
}

// ---------------------------------------------------------------------------
// The outbox: staff replies, and AI drafts whose send was cut off
// ---------------------------------------------------------------------------

type EmailFailureCode =
  | "refused"
  | "delivery_unconfirmed"
  | "channel_disconnected"
  | "no_recipient"
  | "stale_pending"
  | "mailbox_unreachable"
  | "bounced_address"
  | "bounced_sender"
  | "bounced_blocked"
  | "bounced";

const FAILURE_MESSAGES: Record<EmailFailureCode, string> = {
  refused: "The mail server refused the email",
  delivery_unconfirmed: "The mail server never confirmed the email",
  channel_disconnected: "The email inbox of this conversation is not connected",
  no_recipient: "This conversation has no email to answer",
  stale_pending: "This reply was stored but never emailed",
  mailbox_unreachable: "The connected mailbox could not be reached",
  bounced_address: "The customer's address does not take email",
  bounced_sender:
    "The customer's mail server did not accept the sender's address",
  bounced_blocked: "The customer's mail server blocked the email",
  bounced: "The customer's mail server returned the email",
};

/** SMTP failures that end a send before the message is handed over. */
const REFUSED_CODES = new Set(["EAUTH", "EENVELOPE", "EDNS", "ETLS"]);

/**
 * Nodemailer timeouts before any mail is handed over. Its code (`ETIMEDOUT`)
 * and command (`CONN`) do not tell them from a stall in the middle of a send
 * (`SOCKET_TIMEOUT`).
 */
const REFUSED_TIMEOUTS = new Set(["CONNECT_TIMEOUT", "GREETING_TIMEOUT"]);

/** A mailbox whose access was revoked: no retry works until it reconnects. */
function isRevoked(error: unknown): boolean {
  return isMailboxProviderError(error) && error.code === "invalid_grant";
}

/** A mailbox that failed before the email was handed over to it. */
function isMailboxUnreachable(error: unknown): boolean {
  return isMailboxProviderError(error) && error.code === "not_sent";
}

/** A customer address the mailbox cannot write into an email's headers. */
function isBadRecipient(error: unknown): boolean {
  return isMailboxProviderError(error) && error.code === "bad_recipient";
}

/**
 * Whether the email certainly did not go out: the server answered with an
 * error, or was never reached. Anything else (a timeout once connected, a
 * dropped connection) may have been delivered.
 */
export function isRefused(error: unknown): boolean {
  if (isMailboxUnreachable(error) || isBadRecipient(error)) return true;
  if (isMailboxProviderError(error)) {
    return error.status !== null && error.status >= 400 && error.status < 500;
  }
  const { code, responseCode, syscall, timeoutType } = (error ?? {}) as {
    code?: unknown;
    responseCode?: unknown;
    syscall?: unknown;
    timeoutType?: unknown;
  };
  return (
    (typeof responseCode === "number" && responseCode >= 400) ||
    (typeof code === "string" && REFUSED_CODES.has(code)) ||
    (typeof timeoutType === "string" && REFUSED_TIMEOUTS.has(timeoutType)) ||
    syscall === "connect"
  );
}

/**
 * Metadata of a failed reply: its error, and the claim released (a draft's
 * approval with it: it is no longer anyone's reply).
 */
function failWith(code: EmailFailureCode) {
  const deliveryError = {
    code,
    message: FAILURE_MESSAGES[code],
    at: new Date().toISOString(),
  };
  const released = sql`case when ${message.metadata} ? 'email' then jsonb_set(${message.metadata} #- '{email,sendingAt}' #- '{email,approvedBy}', '{email,state}', '"draft"'::jsonb) else coalesce(${message.metadata}, '{}'::jsonb) end`;
  return {
    deliveryStatus: "failed" as const,
    metadata: sql`(${released}) || ${JSON.stringify({ deliveryError })}::jsonb`,
  };
}

const claimStamp = sql`${message.metadata} -> 'email' ->> 'sendingAt'`;
const unclaimed = sql`(${claimStamp}) is null`;
const staleClaim = sql`(${claimStamp})::timestamptz < clock_timestamp() - make_interval(secs => ${STALE_CLAIM_MS / 1000})`;
const isSending = sql`${message.metadata} -> 'email' ->> 'state' = 'sending'`;

function bounceCode(status: string | null): EmailFailureCode {
  // RFC 3463: 1.7 and 1.8 bad sender's address, other 1.x the recipient's,
  // 2.1 mailbox disabled, 7.x security or policy.
  if (status === "5.1.7" || status === "5.1.8") return "bounced_sender";
  if (status?.startsWith("5.1.") || status === "5.2.1") {
    return "bounced_address";
  }
  return status?.startsWith("5.7.") ? "bounced_blocked" : "bounced";
}

/**
 * Fails the reply a bounce notice is about (issue #1094). Only one this inbox
 * sent to the address the notice names: anyone can write such a notice. Null
 * when there is none; "sending" while its send may still be running.
 */
export async function recordEmailBounce(
  channel: { id: string; workspaceId: string },
  email: InboundEmail,
): Promise<"recorded" | "sending" | null> {
  const { bounce } = email;
  if (!bounce) return null;
  // One id only: the others are older replies, which may have arrived.
  const returnedId =
    bounce.messageId ?? email.inReplyTo ?? email.references.at(-1);
  if (!returnedId) return null;
  const [reply] = await db
    .select({
      id: message.id,
      isBeingSent: sql<boolean>`${isSending} and coalesce(not (${staleClaim}), false)`,
      metadata: message.metadata,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(conversation.workspaceId, channel.workspaceId),
        eq(message.providerMessageId, emailProviderKey(channel.id, returnedId)),
        inArray(message.senderType, ["agent", "human"]),
        inArray(
          sql`lower(${message.metadata} -> 'email' ->> 'to')`,
          bounce.recipients,
        ),
      ),
    )
    .limit(1);
  if (!reply) return null;
  const meta = reply.metadata?.email as EmailReplyMetadata | undefined;
  const { attemptId, bounceId, bounceIds = [] } = meta ?? {};
  // Read before, and maybe sent again since.
  if (bounceId === email.messageId || bounceIds.includes(email.messageId)) {
    return "recorded";
  }
  // About an earlier send: this one may have arrived.
  if (attemptId && bounce.attemptId && bounce.attemptId !== attemptId) {
    return "recorded";
  }
  // After an unconfirmed send, a server that omits the attempt header
  // leaves two possible sends. Keep that notice for staff to read (#1276).
  if (meta?.mayHaveArrived && !bounce.attemptId) return null;
  // Minutes at most: the caller holds back the mailbox's later email.
  if (reply.isBeingSent) return "sending";
  // This attempt bounced, but a prior unconfirmed copy could still have arrived.
  const failed = failWith(
    meta?.mayHaveArrived ? "delivery_unconfirmed" : bounceCode(bounce.status),
  );
  await db
    .update(message)
    .set({
      ...failed,
      metadata: sql`jsonb_set(${failed.metadata}, '{email,bounceIds}', ${JSON.stringify([...bounceIds, email.messageId].slice(-MAX_BOUNCE_IDS))}::jsonb)`,
    })
    .where(
      and(
        eq(message.id, reply.id),
        // Not one waiting to be sent again.
        or(inArray(message.deliveryStatus, ["sent", "failed"]), isSending),
        // Nor one sent again since it was read above.
        sql`${message.metadata} #>> '{email,attemptId}' is not distinct from ${attemptId ?? null}::text`,
      ),
    );
  return "recorded";
}

/** An AI draft being sent; `unclaimed` when that began before claims were dated. */
const draftInSending = and(
  eq(message.senderType, "agent"),
  sql`${message.metadata} -> 'email' ->> 'state' = 'sending'`,
);
/**
 * A staff reply still to be emailed, or an AI draft being sent or that staff
 * asked to send again. Never a note, a draft that waits for approval, nor an
 * appointment notice: that has its own email outbox.
 */
const pendingReply = and(
  or(
    eq(message.senderType, "human"),
    draftInSending,
    and(
      eq(message.senderType, "agent"),
      sql`${message.metadata} -> 'email' ->> 'approvedBy' is not null`,
    ),
  ),
  eq(message.deliveryStatus, "pending"),
  isNull(message.nextAttemptAt),
  sql`(${message.metadata} -> 'appointmentNotice') is null`,
);

function failureCodeOf(
  error: unknown,
  { mayHaveArrived }: EmailReplyMetadata,
): EmailFailureCode {
  // A later refusal or disconnect says nothing about the earlier send.
  if (mayHaveArrived) return "delivery_unconfirmed";
  if (isRevoked(error)) return "channel_disconnected";
  const isUnreachable = isMailboxUnreachable(error);
  if (isUnreachable || isBadRecipient(error)) {
    return isUnreachable ? "mailbox_unreachable" : "stale_pending";
  }
  return isRefused(error) ? "refused" : "delivery_unconfirmed";
}

/** The reply, unless this claim was given up or settled meanwhile. */
const heldBy = (claimed: ClaimedEmailReply) =>
  and(
    eq(message.id, claimed.id),
    pendingReply,
    sql`${claimStamp} = ${claimed.sendingAt ?? ""}`,
  );

async function failClaimedReply(
  claimed: ClaimedEmailReply,
  error: unknown,
): Promise<void> {
  const code = failureCodeOf(error, claimed.meta);
  logger.warn(
    { messageId: claimed.id, code, errorName: (error as Error)?.name },
    "Email reply was not sent",
  );
  await db.update(message).set(failWith(code)).where(heldBy(claimed));
}

/**
 * After an approved draft's send failed. One that certainly did not go out is
 * a draft again (an unapproved one: nobody's reply), ready to be approved.
 * Any other may have reached the customer: it fails, and staff are asked
 * before it is sent again. True for the second.
 */
export async function settleFailedDraft(
  claimed: ClaimedEmailReply,
  error: unknown,
): Promise<boolean> {
  if (failureCodeOf(error, claimed.meta) === "delivery_unconfirmed") {
    await failClaimedReply(claimed, error);
    return true;
  }
  const lastError = (error as Error)?.name || "send_failed";
  await db
    .update(message)
    .set({
      metadata: sql`jsonb_set(${message.metadata}, '{email}', ((${message.metadata} -> 'email') - 'approvedBy' - 'sendingAt') || ${JSON.stringify({ state: "draft", lastError })}::jsonb)`,
    })
    .where(heldBy(claimed));
  return false;
}

/** Emails one pending reply; false when someone else has it. */
async function sendPendingReply(
  workspaceId: string,
  messageId: string,
  senderType: "agent" | "human",
  send?: EmailSender,
): Promise<boolean> {
  const claimed = await claimEmailReply({ workspaceId, messageId, senderType });
  if (!claimed.ok) {
    if (claimed.reason === "not_pending") return false;
    // Disabled, or the inbox is gone. No claim to inspect, so check the
    // previous send on the row we are failing.
    const disconnected = failWith("channel_disconnected");
    const failed = await db
      .update(message)
      .set({
        ...disconnected,
        metadata: sql`case when ${message.metadata} #>> '{email,mayHaveArrived}' = 'true'
          then ${failWith("delivery_unconfirmed").metadata}
          else ${disconnected.metadata} end`,
      })
      .where(and(eq(message.id, messageId), pendingReply, unclaimed))
      .returning({ id: message.id });
    return failed.length > 0;
  }
  try {
    await transmitEmailReply(claimed, send);
  } catch (error) {
    await failClaimedReply(claimed, error);
    return true;
  }
  try {
    await recordEmailReplySent(claimed);
  } catch (error) {
    // The email went out: an error here would make staff send it again. The
    // claim stays, and the sweep asks them to check before any re-send.
    logger.error(
      { messageId, errorName: (error as Error)?.name },
      "Email reply was sent but not recorded",
    );
  }
  return true;
}

/**
 * Emails the conversation's pending replies (staff's, and AI drafts staff
 * asked to send again) when it is an email thread (false otherwise, nothing
 * done). Called after the commit that stored them.
 */
export async function deliverPendingEmailReplies(
  input: {
    workspaceId: string;
    conversationId: string;
    /** Stops between replies (worker shutdown). */
    signal?: AbortSignal;
  },
  deps: { send?: EmailSender } = {},
): Promise<boolean> {
  const [conv] = await db
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
        eq(conversation.channel, "email"),
      ),
    )
    .limit(1);
  if (!conv) return false;

  const ofThread = and(eq(message.conversationId, conv.id), pendingReply);
  // Nobody knows how old this claim is: its few minutes start now.
  await db
    .update(message)
    .set({
      metadata: sql`jsonb_set(${message.metadata}, '{email,sendingAt}', to_jsonb(clock_timestamp()))`,
    })
    .where(and(ofThread, draftInSending, unclaimed));
  const interrupted = await db
    .update(message)
    .set(failWith("delivery_unconfirmed"))
    .where(and(ofThread, staleClaim))
    .returning({ id: message.id });
  let isSettled = interrupted.length > 0;

  const due = await db
    .select({
      id: message.id,
      senderType: message.senderType,
      metadata: message.metadata,
    })
    .from(message)
    .where(and(ofThread, unclaimed))
    .orderBy(asc(message.createdAt), asc(message.id))
    .limit(MAX_REPLIES_PER_PUSH);
  for (const reply of due) {
    if (input.signal?.aborted) break;
    if (reply.metadata?.email) {
      const sent = await sendPendingReply(
        input.workspaceId,
        reply.id,
        reply.senderType === "agent" ? "agent" : "human",
        deps.send,
      );
      isSettled = sent || isSettled;
      continue;
    }
    // No email to answer, or stored before staff replies were emailed: too
    // late to send unasked, so staff see it did not go out and may retry.
    const hasRecipient =
      (await staffReplyEnvelope(db, input.workspaceId, conv.id)) !== null;
    await db
      .update(message)
      .set(failWith(hasRecipient ? "stale_pending" : "no_recipient"))
      .where(and(eq(message.id, reply.id), pendingReply, unclaimed));
    isSettled = true;
  }
  return isSettled;
}

/**
 * Settles replies no request is left to send: the process died after the
 * commit, or in the middle of a send (an AI draft's too). The worker runs
 * this on an interval. Returns the conversations handled.
 */
export async function sweepEmailOutbox(
  input: { workspaceId?: string; signal?: AbortSignal } = {},
): Promise<{ conversations: number }> {
  const due = await db
    .selectDistinct({
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(conversation.channel, "email"),
        input.workspaceId
          ? eq(conversation.workspaceId, input.workspaceId)
          : undefined,
        pendingReply,
        or(
          and(
            unclaimed,
            lt(
              message.createdAt,
              sql`${dbClockUtc()} - make_interval(secs => ${SWEEP_UNCLAIMED_AFTER_MS / 1000})`,
            ),
          ),
          staleClaim,
        ),
      ),
    )
    .limit(SWEEP_BATCH);
  for (const target of due) {
    if (input.signal?.aborted) break;
    try {
      await deliverPendingEmailReplies({ ...target, signal: input.signal });
    } catch (error) {
      // One thread's failure must not hold back the others. Error name
      // only: no content or addresses.
      logger.warn(
        { errorName: error instanceof Error ? error.name : "unknown" },
        "Email outbox sweep: send failed",
      );
    }
  }
  return { conversations: due.length };
}
