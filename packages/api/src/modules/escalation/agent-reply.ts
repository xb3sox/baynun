/**
 * An agent's reply written in an external helpdesk (Chatwoot, Zendesk,
 * HubSpot, Freshdesk), delivered like a staff reply from the inbox.
 */
import { and, eq, sql } from "@workspace/db";
import { conversation, message } from "@workspace/db/schema";
import { logger } from "@workspace/shared/logger";

import { staffReplyEnvelope } from "../channels/email/outbound";
import { deliverPendingChannelReplies } from "../channels/push";
import { STORED_READ_CHANNELS } from "../inbox/guards";
import { sendWhatsAppMessage } from "../whatsapp/outbox";
import { safeErrorInfo } from "../whatsapp/service";

import type { AuditTx } from "../audit/service";

interface AgentReplyInput {
  workspaceId: string;
  /** Row-locked by the caller, in `workspaceId`. */
  conversation: Pick<typeof conversation.$inferSelect, "id" | "channel">;
  content: string;
}

/**
 * Stores the reply. Widget and hosted visitors read stored replies; other
 * channels need their sender, so the reply waits `pending`: WhatsApp queues
 * its send job here, Telegram, Meta and email are pushed by
 * `pushAgentReply` once the caller commits.
 */
export async function storeAgentReply(
  tx: AuditTx,
  { workspaceId, conversation: conv, content }: AgentReplyInput,
): Promise<void> {
  const email =
    conv.channel === "email"
      ? await staffReplyEnvelope(tx, workspaceId, conv.id)
      : null;
  const [saved] = await tx
    .insert(message)
    .values({
      conversationId: conv.id,
      senderType: "human",
      content,
      deliveryStatus: STORED_READ_CHANNELS.has(conv.channel)
        ? "sent"
        : "pending",
      ...(email ? { metadata: { email } } : {}),
      createdAt: sql`clock_timestamp()`,
    })
    .returning({ id: message.id });
  if (!saved) throw new Error("Failed to store helpdesk reply");
  if (conv.channel === "whatsapp") {
    // Outside the 24h window the reply is stored `failed` with the
    // reason (staff are notified) instead of queued.
    await sendWhatsAppMessage(tx, { workspaceId, messageId: saved.id });
  }
  await tx
    .update(conversation)
    .set({ lastMessageAt: sql`clock_timestamp()` })
    .where(
      and(
        eq(conversation.id, conv.id),
        eq(conversation.workspaceId, workspaceId),
      ),
    );
}

/**
 * Sends a stored Telegram, Messenger, Instagram or email reply: a network
 * call, so after the commit (a no-op for other channels). A failed send is
 * settled on the message, never thrown; the worker sends what a crash leaves.
 */
export async function pushAgentReply(input: {
  workspaceId: string;
  conversationId: string;
}): Promise<void> {
  await deliverPendingChannelReplies(input).catch((error: unknown) => {
    logger.error(
      { ...safeErrorInfo(error), conversationId: input.conversationId },
      "Pushing the helpdesk reply failed",
    );
  });
}
