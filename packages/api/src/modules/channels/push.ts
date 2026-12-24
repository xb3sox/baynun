/**
 * Pushes a conversation's `pending` replies on the channels that send after
 * the commit (Telegram, issue #522; Messenger and Instagram, issue #107;
 * staff replies by email).
 * Each push is a no-op for a conversation on any other channel; a failed
 * send is settled on its message, never thrown.
 */
import { deliverPendingEmailReplies } from "./email/outbound";
import { deliverPendingMetaReplies } from "./meta/outbound";
import { deliverPendingTelegramReplies } from "./telegram/outbound";

/** True when any reply was settled (sent or failed). */
export async function deliverPendingChannelReplies(input: {
  workspaceId: string;
  conversationId: string;
}): Promise<boolean> {
  const telegram = await deliverPendingTelegramReplies(input);
  const meta = await deliverPendingMetaReplies(input);
  const email = await deliverPendingEmailReplies(input);
  return telegram || meta || email;
}
