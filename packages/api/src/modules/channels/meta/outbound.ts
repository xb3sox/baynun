/**
 * Messenger and Instagram outbound (issue #107): pushes a thread's `pending`
 * agent and staff replies to the customer through the Page, oldest first,
 * with Telegram's ordered claims (`../telegram/outbound.ts`, issue #568).
 *
 * Each reply is claimed before it is sent (`metadata.meta.sendingAt`, on the
 * database clock), only while no older reply of the thread is pending and
 * none is in flight, so concurrent pushes never overtake each other. It is
 * then settled `sent` (with Meta's message id) or `failed` (with
 * `metadata.deliveryError`, the shape the inbox shows and retries). Outside
 * Meta's 24-hour window nothing is sent: the replies fail as
 * `outside_service_window`. Meta has no idempotency key, so a send whose
 * outcome is unknown is never re-sent automatically; it fails as
 * `delivery_unconfirmed` for staff to retry. A Page whose token Meta
 * refuses is disabled (`token_revoked`) until an admin reconnects it.
 */
import {
  aliasedTable,
  and,
  asc,
  eq,
  inArray,
  lt,
  ne,
  notExists,
  or,
  sql,
} from "@workspace/db";
import {
  conversation,
  dbClockUtc,
  message,
  metaChannel,
  metaOAuthSelection,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { recordAuditEvent } from "../../audit/service";
// Not from ./parse: that pulls the WhatsApp service (and its HTTP
// middleware) into the worker bundle, which only needs the push.
import { quickRepliesOf } from "../../chat/quick-replies";
import {
  MISSION_BLOCK_MESSAGES,
  missionReplyBlock,
} from "../../missions/send-guard";
import { getMetaClient, metaFailure } from "./client";
import { decryptPageToken, isMetaChannel, parseMetaThreadKey } from "./secrets";
import { getMetaThreadState } from "./window";

import type {
  MetaClient,
  MetaFailure,
  MetaQuickReply,
  MetaResult,
} from "./client";
import type { MetaPlatform } from "./secrets";
import type { SQL } from "@workspace/db";

/** A claim older than this belongs to a push that died mid-send. */
const STALE_CLAIM_MS = 2 * 60 * 1000;
const MAX_REPLIES_PER_PUSH = 20;
/** Pending replies older than this with no push are the sweep's to send. */
const SWEEP_UNCLAIMED_AFTER_MS = 30 * 1000;
const SWEEP_BATCH = 50;

/** Meta's text limits: Messenger 2000, Instagram 1000 characters. */
export const META_TEXT_LIMITS: Record<MetaPlatform, number> = {
  messenger: 2000,
  instagram: 1000,
};
const MAX_QUICK_REPLIES = 13;
const MAX_QUICK_REPLY_TITLE_CHARS = 20;

/** Why a Page was disabled: Meta refused its token (reconnect needed). */
export const META_TOKEN_REVOKED = "token_revoked";

/** Stored on `message.metadata.deliveryError` for a failed send. */
export interface MetaDeliveryError {
  code: string;
  message: string;
  providerCode: number | null;
  source: "send" | "system";
  at: string;
}

function deliveryError(
  failure: Pick<MetaFailure, "code" | "message" | "providerCode" | "kind">,
  source: MetaDeliveryError["source"],
): MetaDeliveryError {
  return {
    // Meta may have shown it: staff must accept the duplicate risk.
    code: failure.kind === "ambiguous" ? "delivery_unconfirmed" : failure.code,
    message: failure.message,
    providerCode: failure.providerCode,
    source,
    at: new Date().toISOString(),
  };
}

/** Splits text at the platform's limit, preferring line and word breaks. */
export function splitMetaText(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const cut = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const end = cut > max / 2 ? cut : max;
    parts.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  if (rest.length > 0) parts.push(rest);
  return parts;
}

/** A flow reply's quick replies (issue #494), within Meta's limits. */
function quickRepliesFor(
  metadata: Record<string, unknown> | null,
): MetaQuickReply[] {
  return quickRepliesOf(metadata)
    .slice(0, MAX_QUICK_REPLIES)
    .map((reply, index) => ({
      title: reply.label.slice(0, MAX_QUICK_REPLY_TITLE_CHARS),
      payload: `qr:${index}`,
    }));
}

async function sendReply(
  client: MetaClient,
  token: string,
  target: { pageId: string; recipientId: string; platform: MetaPlatform },
  reply: { content: string; metadata: Record<string, unknown> | null },
): Promise<MetaResult<{ messageId: string }>> {
  const parts = splitMetaText(reply.content, META_TEXT_LIMITS[target.platform]);
  const quickReplies = quickRepliesFor(reply.metadata);
  let result: MetaResult<{ messageId: string }> = metaFailure(
    "permanent",
    "empty_message",
    "Nothing to send",
  );
  for (const [index, text] of parts.entries()) {
    const last = index === parts.length - 1;
    result = await client.sendText(token, {
      pageId: target.pageId,
      recipientId: target.recipientId,
      text,
      ...(last && quickReplies.length ? { quickReplies } : {}),
    });
    // Earlier parts already reached the customer: a plain retry would send
    // them twice, so staff must accept that risk (`delivery_unconfirmed`).
    if (!result.ok)
      return index > 0 ? { ...result, kind: "ambiguous" } : result;
  }
  return result;
}

/** Metadata of a failed reply: its error, and the claim released. */
const failWith = (error: MetaDeliveryError) =>
  sql`(coalesce(${message.metadata}, '{}'::jsonb) - 'meta') || jsonb_build_object('deliveryError', ${JSON.stringify(error)}::jsonb, 'meta', coalesce(${message.metadata} -> 'meta', '{}'::jsonb) - 'sendingAt')`;

const unclaimed = sql`(${message.metadata} -> 'meta' ->> 'sendingAt') is null`;

const interrupted = () =>
  failWith(
    deliveryError(
      {
        kind: "ambiguous",
        code: "delivery_unconfirmed",
        message: "The send was interrupted; Meta may have shown it",
        providerCode: null,
      },
      "system",
    ),
  );

/** A pending agent or staff reply of the conversation that a push sends. */
function pendingReplyOf(
  table: typeof message,
  conversationId: string | typeof message.conversationId,
) {
  return and(
    eq(table.conversationId, conversationId),
    inArray(table.senderType, ["agent", "human"]),
    eq(table.deliveryStatus, "pending"),
    // An appointment notice sent by email is the email outbox's to deliver.
    sql`coalesce(${table.metadata} -> 'appointmentNotice' -> 'outcome' ->> 'deliveredTo', '') <> 'email'`,
  );
}

const earlier = aliasedTable(message, "earlier_reply");

/**
 * A reply is claimed only when no older reply of the conversation is still
 * pending, so a push never overtakes another one that is slow to send an
 * older reply (that push sends this one next).
 */
function isOldestPending(conversationId: string) {
  return notExists(
    db
      .select({ one: sql`1` })
      .from(earlier)
      .where(
        and(
          pendingReplyOf(earlier, conversationId),
          or(
            lt(earlier.createdAt, message.createdAt),
            and(
              eq(earlier.createdAt, message.createdAt),
              lt(earlier.id, message.id),
            ),
          ),
        ),
      ),
  );
}

const inflight = aliasedTable(message, "inflight_reply");

/**
 * No other reply of the conversation is being sent: a staff retry (an old
 * reply back to pending) or a reply that committed late never goes out
 * alongside one in flight; the push sending it picks the reply up next.
 */
function isNothingInFlight(conversationId: string) {
  return notExists(
    db
      .select({ one: sql`1` })
      .from(inflight)
      .where(
        and(
          pendingReplyOf(inflight, conversationId),
          sql`(${inflight.metadata} -> 'meta' ->> 'sendingAt') is not null`,
          ne(inflight.id, message.id),
        ),
      ),
  );
}

/**
 * A claim older than STALE_CLAIM_MS, read on the database clock: claims are
 * stamped by web and worker hosts, so one clock.
 */
const staleClaim = sql`((${message.metadata} -> 'meta' ->> 'sendingAt')::timestamptz) < clock_timestamp() - make_interval(secs => ${STALE_CLAIM_MS / 1000})`;

/** Serialises claims per conversation (the claim's checks see each other). */
const claimLock = (conversationId: string) =>
  sql`select pg_advisory_xact_lock(hashtext(${`meta-push:${conversationId}`}))`;

/**
 * Sends what no push is left to send: pushes stop at an older reply another
 * push is sending, so a push that died (redeploy, crash) or reached its
 * per-push limit could leave newer replies pending. The worker runs this on
 * an interval. It also deletes expired Page selections (they hold encrypted
 * Page tokens) that no sign-in came back for. Returns the conversations
 * pushed and the selections deleted.
 */
export async function sweepMetaOutbox(
  input: { workspaceId?: string; signal?: AbortSignal } = {},
): Promise<{ conversations: number; expiredSelections: number }> {
  const expired = await db
    .delete(metaOAuthSelection)
    .where(
      and(
        lt(metaOAuthSelection.expiresAt, new Date()),
        input.workspaceId
          ? eq(metaOAuthSelection.workspaceId, input.workspaceId)
          : undefined,
      ),
    )
    .returning({ id: metaOAuthSelection.id });
  const due = await db
    .selectDistinct({
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        inArray(conversation.channel, ["messenger", "instagram"]),
        input.workspaceId
          ? eq(conversation.workspaceId, input.workspaceId)
          : undefined,
        pendingReplyOf(message, message.conversationId),
        or(
          and(
            unclaimed,
            sql`${message.createdAt} < ${dbClockUtc()} - make_interval(secs => ${SWEEP_UNCLAIMED_AFTER_MS / 1000})`,
          ),
          staleClaim,
        ),
      ),
    )
    .limit(SWEEP_BATCH);
  for (const target of due) {
    if (input.signal?.aborted) break;
    try {
      await deliverPendingMetaReplies({ ...target, signal: input.signal });
    } catch (error) {
      // One thread's failure must not hold back the others. Error name
      // only: no content or tokens.
      logger.warn(
        { errorName: error instanceof Error ? error.name : "unknown" },
        "Meta outbox sweep: push failed",
      );
    }
  }
  return { conversations: due.length, expiredSelections: expired.length };
}

/**
 * A Page whose token Meta refused: no DM routes to it and nothing is sent
 * through it until an admin reconnects it. Audited once, by the system.
 * Only while the refused token is still the stored one: a Page reconnected
 * meanwhile (a fresh token) stays connected. True when the Page no longer
 * answers (disabled here or by another push, or gone): its replies fail.
 */
export async function disableMetaChannel(
  channel: {
    id: string;
    workspaceId: string;
    pageId: string;
    pageTokenEncrypted: string;
  },
  reason: typeof META_TOKEN_REVOKED,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(metaChannel)
      .set({ status: "disabled", disabledReason: reason })
      .where(
        and(
          eq(metaChannel.id, channel.id),
          eq(metaChannel.workspaceId, channel.workspaceId),
          eq(metaChannel.pageTokenEncrypted, channel.pageTokenEncrypted),
          ne(metaChannel.status, "disabled"),
        ),
      )
      .returning({ id: metaChannel.id });
    if (!row) {
      const [current] = await tx
        .select({ status: metaChannel.status })
        .from(metaChannel)
        .where(
          and(
            eq(metaChannel.id, channel.id),
            eq(metaChannel.workspaceId, channel.workspaceId),
          ),
        );
      return !current || current.status === "disabled";
    }
    await recordAuditEvent(
      {
        workspaceId: channel.workspaceId,
        actorType: "system",
        actorId: null,
        action: "meta.page_disabled",
        resourceType: "meta_channel",
        resourceId: row.id,
        diff: { pageId: channel.pageId, reason },
      },
      tx,
    );
    return true;
  });
}

/**
 * Pushes the conversation's pending replies when it is a Messenger or
 * Instagram thread (false otherwise, nothing done). Replies of a
 * disconnected or disabled Page fail as `channel_disconnected`; outside the
 * 24-hour window they fail as `outside_service_window`.
 */
export async function deliverPendingMetaReplies(input: {
  workspaceId: string;
  conversationId: string;
  /** Stops between replies (worker shutdown). */
  signal?: AbortSignal;
}): Promise<boolean> {
  const [conv] = await db
    .select({
      id: conversation.id,
      channel: conversation.channel,
      visitorId: conversation.visitorId,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);
  if (!conv || !isMetaChannel(conv.channel)) return false;

  const outbound = pendingReplyOf(message, conv.id);
  const failAll = (failure: Omit<MetaFailure, "ok">) =>
    db
      .update(message)
      .set({
        deliveryStatus: "failed",
        metadata: failWith(deliveryError(failure, "system")),
      })
      .where(and(outbound, unclaimed));
  const disconnected = {
    kind: "permanent",
    code: "channel_disconnected",
    message: "The Page of this conversation is disconnected",
    providerCode: null,
  } as const;

  await db
    .update(message)
    .set({ deliveryStatus: "failed", metadata: interrupted() })
    .where(and(outbound, staleClaim));

  const thread = parseMetaThreadKey(conv.visitorId);
  const [channel] =
    thread && thread.platform === conv.channel
      ? await db
          .select()
          .from(metaChannel)
          .where(
            and(
              eq(metaChannel.id, thread.channelId),
              eq(metaChannel.workspaceId, input.workspaceId),
            ),
          )
          .limit(1)
      : [];
  const token =
    channel && channel.status !== "disabled" ? decryptPageToken(channel) : null;
  if (!thread || !channel || !token) {
    await failAll(disconnected);
    return true;
  }
  const client = getMetaClient(channel);
  if ("ok" in client) {
    await failAll(client);
    return true;
  }

  const state = await getMetaThreadState(db, input.workspaceId, conv.id);
  if (!state?.windowOpen) {
    await failAll({
      kind: "permanent",
      code: "outside_service_window",
      message: "Meta's 24-hour reply window has closed",
      providerCode: null,
    });
    return true;
  }

  const target = {
    pageId: channel.pageId,
    recipientId: thread.recipientId,
    platform: thread.platform,
  };
  // One reply at a time, oldest first, read again after each send so a
  // reply added meanwhile goes out after the ones before it.
  for (let pushed = 0; pushed < MAX_REPLIES_PER_PUSH; pushed++) {
    if (input.signal?.aborted) break;
    const [reply] = await db
      .select({
        id: message.id,
        content: message.content,
        metadata: message.metadata,
      })
      .from(message)
      .where(and(outbound, unclaimed))
      .orderBy(asc(message.createdAt), asc(message.id))
      .limit(1);
    if (!reply) break;
    const claimed = await db.transaction(async (tx) => {
      await tx.execute(claimLock(conv.id));
      return tx
        .update(message)
        .set({
          metadata: sql`coalesce(${message.metadata}, '{}'::jsonb) || jsonb_build_object('meta', coalesce(${message.metadata} -> 'meta', '{}'::jsonb) || jsonb_build_object('sendingAt', clock_timestamp()))`,
        })
        .where(
          and(
            eq(message.id, reply.id),
            outbound,
            unclaimed,
            isOldestPending(conv.id),
            isNothingInFlight(conv.id),
          ),
        )
        .returning({ id: message.id });
    });
    // Another push is sending this reply or an older one; it sends the rest.
    if (claimed.length === 0) break;

    const settled = and(
      eq(message.id, reply.id),
      eq(message.deliveryStatus, "pending"),
    );
    // A mission message whose mission or contact ended, or that would land
    // in quiet hours or late, is never sent (issue #648).
    const blocked = await missionReplyBlock(reply);
    if (blocked) {
      await db
        .update(message)
        .set({
          deliveryStatus: "failed",
          metadata: failWith(
            deliveryError(
              {
                kind: "permanent",
                code: blocked,
                message: MISSION_BLOCK_MESSAGES[blocked],
                providerCode: null,
              },
              "system",
            ),
          ),
        })
        .where(settled);
      continue;
    }
    let result: MetaResult<{ messageId: string }>;
    try {
      result = await sendReply(client, token, target, reply);
    } catch (error) {
      // A claim left behind would hold back every newer reply: settle it as
      // unconfirmed (Meta may have shown it), then stop: the sweep sends the
      // rest. Callers (a staff reply already stored) must not fail. Error
      // name only: no content or tokens.
      await db
        .update(message)
        .set({ deliveryStatus: "failed", metadata: interrupted() })
        .where(settled)
        .catch(() => undefined);
      logger.warn(
        { errorName: error instanceof Error ? error.name : "unknown" },
        "Meta send threw; reply settled as unconfirmed",
      );
      break;
    }
    // Meta answered: record what it said (a failed write is tried once
    // more, so a sent reply is never shown as unconfirmed).
    await settleReply(reply.id, result, settled).catch(() =>
      settleReply(reply.id, result, settled),
    );
    if (result.ok) continue;
    if (result.code === "unauthorized") {
      // A dead token: the Page stops answering until it is reconnected, and
      // the rest fail. A reconnect since this push read the token sends them
      // instead.
      if (await disableMetaChannel(channel, META_TOKEN_REVOKED)) {
        await failAll(disconnected);
      }
      break;
    }
    // Meta may still show an unconfirmed reply later: a newer one sent now
    // could arrive before it. The sweep sends the rest.
    if (result.kind === "ambiguous") break;
  }
  return true;
}

/** Settles a claimed reply `sent` or `failed` from Meta's answer. */
async function settleReply(
  replyId: string,
  result: MetaResult<{ messageId: string }>,
  settled: SQL | undefined,
): Promise<void> {
  if (result.ok) {
    const sent = {
      messageId: result.value.messageId,
      sentAt: new Date().toISOString(),
    };
    await db
      .update(message)
      .set({
        deliveryStatus: "sent",
        metadata: sql`(coalesce(${message.metadata}, '{}'::jsonb) - 'deliveryError') || jsonb_build_object('meta', (coalesce(${message.metadata} -> 'meta', '{}'::jsonb) - 'sendingAt') || ${JSON.stringify(sent)}::jsonb)`,
      })
      .where(settled);
    return;
  }
  logger.warn(
    { messageId: replyId, code: result.code, kind: result.kind },
    "Meta reply could not be sent",
  );
  await db
    .update(message)
    .set({
      deliveryStatus: "failed",
      metadata: failWith(deliveryError(result, "send")),
    })
    .where(settled);
}

/** Clears a failed reply's error and claim so the next push re-sends it. */
export function resetMetaDelivery() {
  return sql`(coalesce(${message.metadata}, '{}'::jsonb) - 'deliveryError') || jsonb_build_object('meta', coalesce(${message.metadata} -> 'meta', '{}'::jsonb) - 'sendingAt')`;
}
