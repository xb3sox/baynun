/**
 * The visitor-facing "a teammate will reply" notice of a built-in handoff:
 * the escalate API, the model's escalate directive and the analysis job's
 * negative-sentiment handoff (issue #477) all tell the customer the same.
 */
import { message } from "@workspace/db/schema";
import { getTranslation } from "@workspace/i18n/server";

import { sendWhatsAppMessage } from "../whatsapp/outbox";

import type { AuditTx } from "../audit/service";

/** "A teammate will reply" in `locale` (default: the platform's). */
export async function teammateWillReplyText(locale?: string): Promise<string> {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("handoff.teammateWillReply");
}

/**
 * Stores the visitor-facing escalation notice. On WhatsApp it goes through
 * the outbox in the same transaction (one message, one send job: a retried
 * request re-uses neither); on Telegram, Messenger and Instagram it is
 * stored `pending` and pushed with the turn's other pending replies (#522,
 * #107); elsewhere the visitor reads it from the thread.
 */
export async function storeEscalationNotice(
  tx: AuditTx,
  conv: { id: string; channel: string },
  workspaceId: string,
  content: string,
) {
  const pushed =
    conv.channel === "whatsapp" ||
    conv.channel === "telegram" ||
    conv.channel === "messenger" ||
    conv.channel === "instagram";
  const [saved] = await tx
    .insert(message)
    .values({
      conversationId: conv.id,
      senderType: "agent",
      content,
      ...(pushed ? { deliveryStatus: "pending" as const } : {}),
    })
    .returning({ id: message.id });
  if (conv.channel === "whatsapp" && saved) {
    await sendWhatsAppMessage(tx, { workspaceId, messageId: saved.id });
  }
}
