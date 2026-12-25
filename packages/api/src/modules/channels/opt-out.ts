/**
 * Consent on Telegram, Messenger and Instagram (issue #648): the opt-out
 * list of business-initiated messages (missions) on a bot or a Page, as
 * `whatsapp/opt-out.ts` keeps WhatsApp's. A STOP keyword opts the contact
 * out, START back in; a mission reply the model judged a request to stop
 * all messages opts them out too. Consent follows the platform's timestamp
 * of the message, not delivery order, with WhatsApp's tie rules.
 */
import { and, desc, eq, isNotNull, sql } from "@workspace/db";
import { channelOptOut, conversation, message } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { recordAuditEvent } from "../audit/service";
import {
  classifyOptKeyword,
  consentTimeOf,
  contactOfMessage,
  lockConsentContact,
  normalizeKeyword,
} from "../whatsapp/opt-out";

import type { AuditTx } from "../audit/service";
import type { OptOutSource } from "../whatsapp/opt-out";

export type OptOutChannel = (typeof channelOptOut.channel.enumValues)[number];

interface ConsentTarget {
  workspaceId: string;
  channel: OptOutChannel;
  /** The bot (Telegram) or the Page (Messenger, Instagram). */
  channelId: string;
  contactId: string;
}

const targetColumns = (input: ConsentTarget) =>
  input.channel === "telegram"
    ? { telegramChannelId: input.channelId, metaChannelId: null }
    : { telegramChannelId: null, metaChannelId: input.channelId };

/** Rows of this contact on this bot or Page (and platform). */
export function channelConsentOf(input: ConsentTarget) {
  return and(
    eq(channelOptOut.workspaceId, input.workspaceId),
    eq(channelOptOut.channel, input.channel),
    sql`coalesce(${channelOptOut.telegramChannelId}, ${channelOptOut.metaChannelId}) = ${input.channelId}`,
    eq(channelOptOut.contactId, input.contactId),
  );
}

/**
 * The contact of the chat with this thread key, or null for a new chat. A
 * merge (#1095) gives a chat to a contact that may have another channel's
 * identity, so the chat names the person before the contact's own id does.
 */
export async function contactOfChat(
  tx: AuditTx,
  input: { workspaceId: string; channel: OptOutChannel; threadKey: string },
): Promise<string | null> {
  const [chat] = await tx
    .select({ contactId: conversation.contactId })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, input.workspaceId),
        eq(conversation.channel, input.channel),
        eq(conversation.visitorId, input.threadKey),
        isNotNull(conversation.contactId),
      ),
    )
    .orderBy(desc(conversation.lastMessageAt))
    .limit(1);
  return chat?.contactId ?? null;
}

/**
 * Applies the STOP or START keyword of a STORED message (its stored text and
 * consent time, never the delivery's); anything else does nothing, and a
 * button, quick-reply or postback tap is never a keyword (as on WhatsApp,
 * #510). Idempotent, so every delivery of the same message calls it: a
 * provider delivers again when the consent write failed after the message
 * was stored. Returns the transition that happened, or null.
 */
export async function applyStoredChannelKeyword(
  input: Omit<ConsentTarget, "contactId"> & { messageId: string },
): Promise<"opted_out" | "opted_in" | null> {
  const [stored] = await db
    .select({
      content: message.content,
      metadata: message.metadata,
      createdAt: message.createdAt,
      contactId: conversation.contactId,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(message.id, input.messageId),
        eq(conversation.workspaceId, input.workspaceId),
        eq(conversation.channel, input.channel),
      ),
    )
    .limit(1);
  if (!stored?.contactId || stored.metadata?.type !== "text") return null;
  const kind = classifyOptKeyword(stored.content);
  if (!kind) return null;
  return recordChannelOptOut({
    ...input,
    contactId: stored.contactId,
    eventAt: consentTimeOf(stored),
    optedOut: kind === "opt_out",
    source: { kind: "keyword", keyword: normalizeKeyword(stored.content) },
  });
}

/**
 * Records an opt-out (or opt-in) of a contact on a bot or Page. A message
 * older than the stored one is ignored, so a late START never undoes a
 * newer STOP. On a tie a keyword opt-out wins; a mission opt-out (no
 * keyword) never wins a tie, and an opt-in wins a tie against it.
 * Idempotent. Returns the transition that happened, or null.
 */
export async function recordChannelOptOut(
  input: ConsentTarget & {
    messageId: string;
    eventAt: Date;
    optedOut: boolean;
    source: OptOutSource;
  },
): Promise<"opted_out" | "opted_in" | null> {
  const { optedOut, source } = input;
  const keyword = source.kind === "keyword" ? source.keyword : null;
  const keywordOptOut = optedOut && source.kind === "keyword";

  return db.transaction(async (tx) => {
    const contactId = await lockConsentContact(
      tx,
      input.workspaceId,
      input.contactId,
      contactOfMessage(input.workspaceId, input.messageId),
    );
    if (!contactId) return null;
    // Serialises consent changes of one contact on one bot or Page, also
    // before the first row exists, so each one is read and audited once.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`ch-consent:${input.channel}:${input.channelId}:${contactId}`}))`,
    );
    const [previous] = await tx
      .select({
        id: channelOptOut.id,
        optedOut: channelOptOut.optedOut,
        eventAt: channelOptOut.eventAt,
        keyword: channelOptOut.keyword,
      })
      .from(channelOptOut)
      .where(channelConsentOf({ ...input, contactId }))
      .limit(1)
      .for("update");
    if (previous) {
      const stored = previous.eventAt.getTime();
      const incoming = input.eventAt.getTime();
      const winsTie =
        keywordOptOut ||
        (!optedOut && previous.optedOut && previous.keyword === null);
      if (stored > incoming || (stored === incoming && !winsTie)) return null;
      await tx
        .update(channelOptOut)
        .set({
          optedOut,
          eventAt: input.eventAt,
          keyword,
          sourceMessageId: input.messageId,
        })
        .where(eq(channelOptOut.id, previous.id));
    } else {
      await tx.insert(channelOptOut).values({
        workspaceId: input.workspaceId,
        channel: input.channel,
        ...targetColumns(input),
        contactId,
        optedOut,
        eventAt: input.eventAt,
        keyword,
        sourceMessageId: input.messageId,
      });
    }
    // An opt-in is stored even with nothing to lift (a late older STOP
    // then cannot win), but only a change is audited.
    if ((previous?.optedOut ?? false) === optedOut) return null;

    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: source.kind === "keyword" ? "webhook" : "system",
        action: optedOut
          ? "channel.contact_opted_out"
          : "channel.contact_opted_in",
        resourceType: "contact",
        resourceId: contactId,
        diff: {
          channel: input.channel,
          channelId: input.channelId,
          messageId: input.messageId,
          ...(source.kind === "keyword"
            ? { keyword: source.keyword }
            : { source: "mission", missionId: source.missionId }),
        },
      },
      tx,
    );
    return optedOut ? "opted_out" : "opted_in";
  });
}
