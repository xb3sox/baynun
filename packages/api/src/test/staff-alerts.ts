import { and, asc, eq, sql } from "@workspace/db";
import {
  agent,
  conversation,
  message,
  notification,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

/** Runs `send` while the agent has `status`, then sets it live again. */
export async function withAgentStatus(
  agentId: string,
  status: "draft" | "paused",
  send: () => Promise<unknown>,
) {
  await db.update(agent).set({ status }).where(eq(agent.id, agentId));
  try {
    await send();
  } finally {
    await db
      .update(agent)
      .set({ status: "active" })
      .where(eq(agent.id, agentId));
  }
}

/** Who has the conversation, why, and the bell alerts about it. */
export async function staffStateOf(conversationId: string) {
  const [conv] = await db
    .select({
      status: conversation.status,
      reason: conversation.escalationReason,
    })
    .from(conversation)
    .where(eq(conversation.id, conversationId));
  const alerts = await db
    .select({ title: notification.title })
    .from(notification)
    .where(eq(notification.resourceRef, conversationId))
    .orderBy(asc(notification.createdAt));
  return { ...conv, alerts: alerts.map((row) => row.title) };
}

/** A conversation handed to staff once. */
export const handedOff = (reason: string, status = "waiting") => ({
  status,
  reason,
  alerts: ["A conversation needs a person"],
});

export const MEDIA_NOTICE = {
  en: "Thanks. A teammate will reply here.",
  ar: "شكرًا لك. سيرد عليك أحد أعضاء فريقنا هنا.",
} as const;

/** The "a teammate will reply" notices to messages without text (#1062). */
export async function mediaNoticesOf(conversationId: string) {
  const rows = await db
    .select({ content: message.content })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "agent"),
        sql`${message.metadata}->>'mediaNotice' = 'true'`,
      ),
    )
    .orderBy(asc(message.createdAt));
  return rows.map((row) => row.content);
}

/** What the customer reads while the agent is paused. */
export const TEAM_REPLY = MEDIA_NOTICE;

/** Every reply stored for the customer that no person wrote. */
export async function repliesOf(conversationId: string) {
  const rows = await db
    .select({ content: message.content })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "agent"),
      ),
    )
    .orderBy(asc(message.createdAt));
  return rows.map((row) => row.content);
}
