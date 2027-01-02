/**
 * The browser names each message it sends with a random key, and a retry of
 * the same message repeats it: each message is stored once, whatever part of
 * the exchange was lost. Stored as the message's `providerMessageId`, whose
 * unique index settles two identical requests that arrive at once.
 */
import { createHash } from "node:crypto";

import { and, eq, ne } from "@workspace/db";
import { conversation, message } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

/** 128 random bits as hex. */
export const MESSAGE_KEY_PATTERN = /^[0-9a-f]{32}$/;

const PREFIX = "web:";

/**
 * One conversation's own, so no key meets another agent's or visitor's. Only
 * half of the key is stored: the whole one, which finds a first message's
 * conversation, never leaves the visitor's browser and its requests.
 */
export const webMessageId = (
  agentId: string,
  conversationId: string,
  messageKey: string,
) => `${PREFIX}${agentId}:${conversationId}:${messageKey.slice(0, 16)}`;

/** The stored half of a message's key; null for other channels. */
export const messageKeyOf = (providerMessageId: string | null) =>
  providerMessageId?.startsWith(PREFIX)
    ? (providerMessageId.split(":").at(-1) ?? null)
    : null;

/**
 * The conversation a first message starts: a repeat that never learnt the id
 * finds the same one. Worth nothing without a visitor token, like any id.
 */
export const firstConversationId = (
  agentId: string,
  visitorId: string,
  messageKey: string,
) =>
  createHash("sha256")
    .update(JSON.stringify([agentId, visitorId, messageKey]))
    .digest("base64url")
    .slice(0, 32);

/** The conversation this visitor's repeated first message already started. */
export async function findStartedConversation(input: {
  workspaceId: string;
  agentId: string;
  visitorId: string;
  messageKey: string;
}) {
  const [started] = await db
    .select({ id: conversation.id, contactId: conversation.contactId })
    .from(conversation)
    .where(
      and(
        eq(
          conversation.id,
          firstConversationId(input.agentId, input.visitorId, input.messageKey),
        ),
        eq(conversation.workspaceId, input.workspaceId),
        eq(conversation.agentId, input.agentId),
        eq(conversation.visitorId, input.visitorId),
        ne(conversation.channel, "playground"),
      ),
    )
    .limit(1);
  return started;
}

/** The stored message with this key, if the conversation has it. */
export async function findKeyedMessageId(
  agentId: string,
  conversationId: string,
  messageKey: string,
): Promise<string | undefined> {
  const [stored] = await db
    .select({ id: message.id })
    .from(message)
    .where(
      and(
        eq(
          message.providerMessageId,
          webMessageId(agentId, conversationId, messageKey),
        ),
        eq(message.conversationId, conversationId),
        eq(message.senderType, "visitor"),
      ),
    )
    .limit(1);
  return stored?.id;
}
