/**
 * The visitor-facing "a teammate will reply" notice of a built-in handoff:
 * the escalate API, the model's escalate directive and the analysis job's
 * negative-sentiment handoff (issue #477) all tell the customer the same.
 */
import { and, desc, eq, gt, sql } from "@workspace/db";
import { message } from "@workspace/db/schema";
import { getTranslation } from "@workspace/i18n/server";

import { clarifyLanguage } from "../chat/clarify-options";
import { sendWhatsAppMessage } from "../whatsapp/outbox";
import { handOffToStaff, withAiTurnGuard } from "./handoff";

import type { AuditTx } from "../audit/service";

/**
 * The language to write a fixed text to the customer in: that of their own
 * words, else (a number, an emoji) the agent's, else the request's.
 */
export function customerLocale(input: {
  text: string;
  agentLanguage?: string;
  requestLocale?: string;
}): string | undefined {
  return /\p{L}/u.test(input.text)
    ? clarifyLanguage(input.text)
    : (input.agentLanguage ?? input.requestLocale);
}

/** Why a chat or call outside business hours went to staff. */
export const OUT_OF_HOURS_REASON = "out_of_hours";

/** The built-in reply outside business hours. */
export async function outOfHoursText(locale?: string): Promise<string> {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("handoff.outOfHours");
}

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
  extra: Pick<typeof message.$inferInsert, "metadata" | "deliveryStatus"> = {},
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
      ...extra,
    })
    .returning({ id: message.id });
  if (conv.channel === "whatsapp" && saved) {
    await sendWhatsAppMessage(tx, { workspaceId, messageId: saved.id });
  }
}

const MEDIA_NOTICE_EVERY_MS = 24 * 60 * 60 * 1000;

/**
 * Stored content that is not the customer's words: a placeholder the channels
 * write (`[image]`, or `[document] price.pdf` with a detail), an email's inline
 * pictures (`[image: a.jpg]`, `[cid:a.png@1]`, as in `hasWords`), or a bot
 * command such as `/start`. A text such as "[urgent] Are you open?" is their words.
 */
const NOT_THEIR_WORDS =
  "^(\\[[a-z0-9_ ]+\\]$|\\[(document|sticker|location|reaction)\\] |(\\[(image: |cid:)[^][]*\\]\\s*)+$|/[a-zA-Z])";

/**
 * A photo, voice note or other message without text (issue #1062): the AI
 * cannot read it, so the chat goes to staff and the customer is told, at most
 * once a day per chat. Checked and written under the conversation lock, so a
 * redelivery or a second photo adds nothing.
 */
export async function handOffMediaOnly(input: {
  workspaceId: string;
  conversationId: string;
  channel: string;
  recorded: { messageId: string; aiAnswers: boolean };
  agentLanguage: string | undefined;
}): Promise<void> {
  const { workspaceId, conversationId, channel, recorded } = input;
  if (!recorded.aiAnswers) return;
  await withAiTurnGuard(
    { workspaceId, conversationId, visitorMessageId: recorded.messageId },
    async (tx) => {
      const [noticed] = await tx
        .select({ id: message.id })
        .from(message)
        .where(
          and(
            eq(message.conversationId, conversationId),
            eq(message.senderType, "agent"),
            sql`${message.metadata}->>'mediaNotice' = 'true'`,
            gt(message.createdAt, new Date(Date.now() - MEDIA_NOTICE_EVERY_MS)),
          ),
        )
        .limit(1);
      if (!noticed) {
        // The customer's last own words.
        const [lastWords] = await tx
          .select({ content: message.content })
          .from(message)
          .where(
            and(
              eq(message.conversationId, conversationId),
              eq(message.senderType, "visitor"),
              sql`${message.content} !~ ${NOT_THEIR_WORDS}`,
            ),
          )
          .orderBy(desc(message.createdAt))
          .limit(1);
        await storeEscalationNotice(
          tx,
          { id: conversationId, channel },
          workspaceId,
          await teammateWillReplyText(
            customerLocale({
              text: lastWords?.content ?? "",
              agentLanguage: input.agentLanguage,
            }),
          ),
          { metadata: { mediaNotice: true }, deliveryStatus: "pending" },
        );
      }
      await handOffToStaff(tx, {
        workspaceId,
        conversationId,
        channel,
        reason: "media_only",
      });
    },
  );
}
