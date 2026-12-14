/**
 * Email channel for the support inbox (issue #108).
 *
 * Inbound: the parse webhook stores each email as a visitor message whose
 * provider id is `email:<inbox>:<Message-ID>` (idempotent redelivery), in
 * the conversation its In-Reply-To / References point at, else a new one.
 *
 * Outbound: the AI turn stores its reply `pending`; it becomes a draft
 * (`metadata.email.state = "draft"`). In `draft` mode staff approve it
 * (optionally edited) before it is sent; in `auto` mode it is sent right
 * away. A sent reply carries its own Message-ID, so the customer's answer
 * threads back into the same conversation.
 */
import { createHash, randomBytes } from "node:crypto";

import { and, eq, inArray, isNull, sql } from "@workspace/db";
import {
  agent,
  contact,
  conversation,
  emailChannel,
  message,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { sendRawEmail } from "@workspace/email/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { generateId, HttpException } from "@workspace/shared/utils";

import { checkAndConsumeRateLimits } from "../../abuse/rate-limiter";
import { executeGroundedChatTurn } from "../../chat/service";
import { recordVisitorMessage } from "../../escalation/handoff";
import { assertNoReplyCollision } from "../../inbox/collision";
import { enqueueConversationCreated } from "../../webhooks/outbox";
import { mailboxSenderFor } from "./mailbox/send";
import { replySubject } from "./parse";

import type { RateLimitBucketSpec } from "../../abuse/rate-limiter";
import type { ReplyCollisionCheck } from "../../inbox/collision";
import type { InboundEmail } from "./parse";

export type EmailChannelRow = typeof emailChannel.$inferSelect;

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
  lastError?: string;
}

export interface EmailSender {
  (email: {
    to: string;
    subject: string;
    text: string;
    messageId: string;
    inReplyTo?: string;
    references?: string[];
    replyTo: string;
  }): Promise<void>;
}

const defaultSender: EmailSender = (email) => sendRawEmail(email);

/** Auto replies one inbox, and one workspace, may send (issue #459). */
export interface EmailEgressCaps {
  inboxPerHour: number;
  inboxPerDay: number;
  workspacePerHour: number;
  workspacePerDay: number;
}

export const DEFAULT_EMAIL_EGRESS_CAPS: EmailEgressCaps = {
  inboxPerHour: 30,
  inboxPerDay: 200,
  workspacePerHour: 60,
  workspacePerDay: 500,
};

export interface EmailEgressOptions {
  caps?: EmailEgressCaps;
  /** Clock for the cap windows (tests). */
  now?: () => number;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** The shared (Postgres) counters one auto reply takes a slot from. */
export function emailEgressBuckets(
  channel: Pick<EmailChannelRow, "id" | "workspaceId">,
  caps: EmailEgressCaps,
): RateLimitBucketSpec[] {
  const inbox = `email:egress:inbox:${channel.id}`;
  const workspace = `email:egress:workspace:${channel.workspaceId}`;
  return [
    {
      scope: "workspace",
      key: `${inbox}:hour`,
      limit: caps.inboxPerHour,
      windowMs: HOUR_MS,
    },
    {
      scope: "workspace",
      key: `${inbox}:day`,
      limit: caps.inboxPerDay,
      windowMs: DAY_MS,
    },
    {
      scope: "workspace",
      key: `${workspace}:hour`,
      limit: caps.workspacePerHour,
      windowMs: HOUR_MS,
    },
    {
      scope: "workspace",
      key: `${workspace}:day`,
      limit: caps.workspacePerDay,
      windowMs: DAY_MS,
    },
  ];
}

/**
 * Takes one slot from every egress cap, all or nothing. False when a cap is
 * full or the limiter store is down (fail closed): the reply is not sent.
 */
export async function consumeEmailEgress(
  channel: Pick<EmailChannelRow, "id" | "workspaceId">,
  options: EmailEgressOptions = {},
): Promise<boolean> {
  try {
    const outcome = await checkAndConsumeRateLimits(
      emailEgressBuckets(channel, options.caps ?? DEFAULT_EMAIL_EGRESS_CAPS),
      options.now?.() ?? Date.now(),
      "closed",
    );
    return outcome.allowed;
  } catch {
    return false;
  }
}

export function hashInboundToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateInboundToken(): string {
  return randomBytes(24).toString("base64url");
}

/** Provider id of an email in one inbox: Message-IDs are not unique globally. */
export function emailProviderKey(channelId: string, messageId: string): string {
  return `email:${channelId}:${messageId}`;
}

/** A new Message-ID on the support address's domain. */
export function newMessageId(supportAddress: string): string {
  const domain = supportAddress.split("@")[1] ?? "localhost";
  return `<${generateId()}@${domain}>`;
}

export async function findChannelByToken(
  token: string,
): Promise<EmailChannelRow | null> {
  const [row] = await db
    .select()
    .from(emailChannel)
    .where(eq(emailChannel.inboundTokenHash, hashInboundToken(token)))
    .limit(1);
  return row ?? null;
}

function isUniqueViolation(error: unknown): boolean {
  const code =
    (error as { code?: unknown; cause?: { code?: unknown } } | null)?.cause
      ?.code ?? (error as { code?: unknown } | null)?.code;
  return code === "23505";
}

async function findOrCreateContact(
  workspaceId: string,
  email: InboundEmail,
): Promise<string> {
  return db.transaction(async (tx) => {
    // Serialise find-or-create per address (the trusted-email unique index
    // is the backstop).
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`email-contact:${workspaceId}:${email.from}`}))`,
    );
    // Only a trusted address (this channel's earlier senders, staff edits,
    // imports) identifies the person; a widget visitor's self-reported
    // email never pulls this thread onto their contact (issue #480).
    const [found] = await tx
      .select({ id: contact.id })
      .from(contact)
      .where(
        and(
          eq(contact.workspaceId, workspaceId),
          eq(contact.email, email.from),
          eq(contact.emailTrusted, true),
        ),
      )
      .limit(1);
    if (found) return found.id;
    const [created] = await tx
      .insert(contact)
      .values({
        workspaceId,
        email: email.from,
        emailTrusted: true,
        name: email.fromName,
        channel: "email",
      })
      .returning({ id: contact.id });
    if (!created) throw new Error("Email contact could not be created");
    return created.id;
  });
}

/**
 * Reply threading: the conversation of the newest stored email this one
 * answers (In-Reply-To, then References newest first), in this inbox's
 * workspace and agent, owned by the sender's contact. Message-IDs are not
 * secret (forwarded and CC'd copies carry them), so another sender never
 * joins a conversation: null starts a new one.
 */
export async function findThreadConversation(
  channel: EmailChannelRow,
  email: Pick<InboundEmail, "inReplyTo" | "references">,
  contactId: string,
): Promise<string | null> {
  const ids = [
    ...(email.inReplyTo ? [email.inReplyTo] : []),
    ...[...email.references].reverse(),
  ];
  if (ids.length === 0) return null;
  const keys = ids.map((id) => emailProviderKey(channel.id, id));
  const rows = await db
    .select({
      conversationId: message.conversationId,
      providerMessageId: message.providerMessageId,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        inArray(message.providerMessageId, keys),
        eq(conversation.workspaceId, channel.workspaceId),
        eq(conversation.agentId, channel.agentId),
        eq(conversation.channel, "email"),
        eq(conversation.contactId, contactId),
      ),
    );
  for (const key of keys) {
    const hit = rows.find((row) => row.providerMessageId === key);
    if (hit) return hit.conversationId;
  }
  return null;
}

export interface StoredInboundEmail {
  conversationId: string;
  recorded: Awaited<ReturnType<typeof recordVisitorMessage>>;
  email: InboundEmail;
}

/** Stores one inbound email. Null for a redelivered Message-ID. */
export async function storeInboundEmail(
  channel: EmailChannelRow,
  email: InboundEmail,
): Promise<StoredInboundEmail | null> {
  const providerMessageId = emailProviderKey(channel.id, email.messageId);
  const [dupe] = await db
    .select({ id: message.id })
    .from(message)
    .where(eq(message.providerMessageId, providerMessageId))
    .limit(1);
  if (dupe) return null;

  const contactId = await findOrCreateContact(channel.workspaceId, email);
  let conversationId = await findThreadConversation(channel, email, contactId);
  if (!conversationId) {
    conversationId = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(conversation)
        .values({
          workspaceId: channel.workspaceId,
          agentId: channel.agentId,
          contactId,
          visitorId: `em:${channel.id}:${contactId}`,
          channel: "email",
          status: "active",
          handlingMode: "ai",
          title: email.subject || null,
        })
        .returning({ id: conversation.id });
      if (!created) throw new Error("Email conversation could not be created");
      await enqueueConversationCreated(tx, {
        workspaceId: channel.workspaceId,
        conversationId: created.id,
        agentId: channel.agentId,
        channel: "email",
      });
      return created.id;
    });
  }

  try {
    const recorded = await recordVisitorMessage({
      workspaceId: channel.workspaceId,
      conversationId,
      content: email.text,
      providerMessageId,
      metadata: {
        email: {
          channelId: channel.id,
          from: email.from,
          subject: email.subject,
          messageId: email.messageId,
          inReplyTo: email.inReplyTo,
          references: email.references,
          autoSubmitted: email.isAutoSubmitted,
        },
      },
    });
    return { conversationId, recorded, email };
  } catch (error) {
    // A concurrent redelivery of the same email won the unique index.
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

/**
 * Turns the AI's `pending` replies in the conversation into drafts that
 * answer `inbound`, and returns their ids.
 */
export async function draftPendingReplies(
  channel: EmailChannelRow,
  stored: StoredInboundEmail,
): Promise<string[]> {
  const { email } = stored;
  const draft: EmailReplyMetadata = {
    state: "draft",
    channelId: channel.id,
    to: email.from,
    subject: replySubject(email.subject),
    inReplyTo: email.messageId,
    references: [...email.references, email.messageId].slice(-50),
  };
  const rows = await db
    .update(message)
    .set({
      metadata: sql`coalesce(${message.metadata}, '{}'::jsonb) || ${JSON.stringify({ email: draft })}::jsonb`,
    })
    .where(
      and(
        eq(message.conversationId, stored.conversationId),
        eq(message.senderType, "agent"),
        eq(message.deliveryStatus, "pending"),
        isNull(message.nextAttemptAt),
        sql`(${message.metadata} -> 'email') is null`,
      ),
    )
    .returning({ id: message.id });
  return rows.map((row) => row.id);
}

/**
 * Runs the AI on a stored email (when the handoff state lets it), then
 * drafts its reply; `auto` inboxes send it right away while the egress caps
 * allow, else it waits as a draft for staff approval.
 */
export async function runEmailAiTurn(
  channel: EmailChannelRow,
  stored: StoredInboundEmail,
  deps: {
    send?: EmailSender;
    waitUntil?: (task: Promise<unknown>) => void;
    egress?: EmailEgressOptions;
  } = {},
): Promise<void> {
  if (stored.email.isAutoSubmitted || !stored.recorded.aiAnswers) return;
  const [foundAgent] = await db
    .select()
    .from(agent)
    .where(
      and(
        eq(agent.id, channel.agentId),
        eq(agent.workspaceId, channel.workspaceId),
        eq(agent.status, "active"),
      ),
    )
    .limit(1);
  if (!foundAgent) return;

  const res = await executeGroundedChatTurn({
    foundAgent,
    workspaceId: channel.workspaceId,
    visitorId: "",
    channel: "email",
    conversationId: stored.conversationId,
    recordedVisitorMessage: stored.recorded,
    messages: [{ role: "user", content: stored.email.text }],
    waitUntil: deps.waitUntil,
  });
  // The reply is persisted when the stream completes.
  await res.text();

  const drafted = await draftPendingReplies(channel, stored);
  if (channel.replyMode !== "auto") return;
  for (const messageId of drafted) {
    if (!(await consumeEmailEgress(channel, deps.egress))) {
      logger.warn(
        { channelId: channel.id, messageId },
        "Email auto reply kept as a draft: egress cap reached",
      );
      continue;
    }
    await sendEmailReply(
      { workspaceId: channel.workspaceId, messageId },
      { send: deps.send },
    ).catch((error: unknown) => {
      logger.error(
        { messageId, error: (error as Error)?.name },
        "Email reply send failed",
      );
    });
  }
}

function draftNotFound(): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "email.draft_not_found",
    message: "Email draft not found",
  });
}

/**
 * Sends one draft reply (staff approval, or `auto` mode): claims it
 * (`draft` → `sending`, so a double click sends once), sends it with
 * threading headers, then records `sent`. A failed send returns it to
 * `draft` with the error, ready to be approved again. A staff approval is a
 * reply: it takes the conversation lock replies take and is checked for a
 * reply collision first (issue #517); the claim names the approver, so a
 * teammate's later reply sees it.
 */
export async function sendEmailReply(
  input: {
    workspaceId: string;
    messageId: string;
    /** Staff-edited text; the AI's draft is sent as is otherwise. */
    content?: string;
    approvedBy?: string;
    /** What the approver had seen (staff approvals only). */
    collision?: ReplyCollisionCheck;
  },
  deps: { send?: EmailSender } = {},
): Promise<{ messageId: string; emailMessageId: string }> {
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
        eq(message.senderType, "agent"),
        eq(message.deliveryStatus, "pending"),
      ),
    )
    .limit(1);
  const meta = row?.metadata?.email as EmailReplyMetadata | undefined;
  if (!row || !meta) throw draftNotFound();
  if (row.channelStatus === "disabled") {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "email.channel_disabled",
      message: "This email inbox is disabled",
    });
  }

  const content = input.content?.trim() || row.content;
  const emailMessageId = newMessageId(row.channelAddress);
  const approvedBy = input.approvedBy;
  const sending = sql`jsonb_set(${message.metadata}, '{email,state}', '"sending"'::jsonb)`;
  const claimed = await db.transaction(async (tx) => {
    // The inbox, held until the claim commits: a mailbox disconnect (which
    // pauses the inbox) runs wholly before or after this, so the sender is
    // never chosen from a half-disconnected inbox (#523).
    const [channelNow] = await tx
      .select({ status: emailChannel.status })
      .from(emailChannel)
      .where(eq(emailChannel.id, meta.channelId))
      .for("share");
    if (!channelNow || channelNow.status === "disabled") {
      return { claimed: [], mailboxSender: null, isDisabled: true };
    }
    // A connected Gmail / Outlook mailbox sends as itself.
    const mailboxSender = await mailboxSenderFor(meta.channelId, {}, tx);
    if (approvedBy) {
      // Same lock as a staff reply: of a reply and an approval, the second
      // sees the first.
      await tx
        .select({ id: conversation.id })
        .from(conversation)
        .where(eq(conversation.id, row.conversationId))
        .for("no key update");
      await assertNoReplyCollision(
        tx,
        {
          workspaceId: input.workspaceId,
          conversationId: row.conversationId,
          userId: approvedBy,
        },
        input.collision ?? {},
      );
    }
    const rows = await tx
      .update(message)
      .set({
        content,
        metadata: approvedBy
          ? sql`jsonb_set(${sending}, '{email,approvedBy}', ${JSON.stringify(approvedBy)}::jsonb)`
          : sending,
      })
      .where(
        and(
          eq(message.id, row.id),
          eq(message.deliveryStatus, "pending"),
          sql`${message.metadata} -> 'email' ->> 'state' = 'draft'`,
        ),
      )
      .returning({ id: message.id });
    return { claimed: rows, mailboxSender, isDisabled: false };
  });
  if (claimed.isDisabled) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "email.channel_disabled",
      message: "This email inbox is disabled",
    });
  }
  if (claimed.claimed.length === 0) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "email.draft_not_pending",
      message: "This draft is already being sent or was sent",
    });
  }

  try {
    const send = claimed.mailboxSender ?? deps.send ?? defaultSender;
    await send({
      to: meta.to,
      subject: meta.subject,
      text: content,
      messageId: emailMessageId,
      inReplyTo: meta.inReplyTo ?? undefined,
      references: meta.references.length > 0 ? meta.references : undefined,
      replyTo: row.channelAddress,
    });
  } catch (error) {
    const lastError = (error as Error)?.name || "send_failed";
    await db
      .update(message)
      .set({
        // Back to an unapproved draft: no longer anyone's reply.
        metadata: sql`jsonb_set(jsonb_set(${message.metadata} #- '{email,approvedBy}', '{email,state}', '"draft"'::jsonb), '{email,lastError}', ${JSON.stringify(lastError)}::jsonb)`,
      })
      .where(eq(message.id, row.id));
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "email.send_failed",
      message: "The email could not be sent",
    });
  }

  const sent: EmailReplyMetadata = {
    ...meta,
    state: "sent",
    messageId: emailMessageId,
    sentAt: new Date().toISOString(),
    ...(input.approvedBy ? { approvedBy: input.approvedBy } : {}),
  };
  delete sent.lastError;
  await db
    .update(message)
    .set({
      deliveryStatus: "sent",
      // The customer's answer threads back through this id.
      providerMessageId: emailProviderKey(meta.channelId, emailMessageId),
      metadata: sql`coalesce(${message.metadata}, '{}'::jsonb) || ${JSON.stringify({ email: sent })}::jsonb`,
    })
    .where(eq(message.id, row.id));
  return { messageId: row.id, emailMessageId };
}
