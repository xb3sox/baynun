import { asc, eq } from "@workspace/db";
import { agent, conversation, notification } from "@workspace/db/schema";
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
