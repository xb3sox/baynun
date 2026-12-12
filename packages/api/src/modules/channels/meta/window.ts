/**
 * Meta's 24-hour standard messaging window for Messenger and Instagram
 * (issue #107), computed like WhatsApp's (`whatsapp/window.ts`): a customer
 * DM opens (or resets) the window in which the Page may answer; once it
 * closes, a free-form reply is refused. The window comes from stored data:
 * the newest `visitor` message of the thread, counted from Meta's own
 * timestamp (`providerSentAt`) or our receipt time if earlier, minus a
 * small clock-skew margin.
 */
import { and, eq } from "@workspace/db";
import { conversation, message } from "@workspace/db/schema";

import {
  inboundAt,
  isServiceWindowOpen,
  serviceWindowClosesAt,
} from "../../whatsapp/window";
import { isMetaChannel, parseMetaThreadKey } from "./secrets";

import type { AuditTx } from "../../audit/service";
import type { MetaPlatform } from "./secrets";
import type { db } from "@workspace/db/server";

export interface MetaThreadState {
  platform: MetaPlatform;
  channelId: string;
  recipientId: string;
  lastInboundAt: Date | null;
  windowOpen: boolean;
  windowClosesAt: Date | null;
}

type Executor = AuditTx | typeof db;

/**
 * Window state of a Messenger or Instagram thread, scoped to `workspaceId`.
 * Null when the conversation is not such a thread of that workspace.
 */
export async function getMetaThreadState(
  executor: Executor,
  workspaceId: string,
  conversationId: string,
  now: Date = new Date(),
): Promise<MetaThreadState | null> {
  const [conv] = await executor
    .select({
      visitorId: conversation.visitorId,
      channel: conversation.channel,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!conv || !isMetaChannel(conv.channel)) return null;
  const thread = parseMetaThreadKey(conv.visitorId);
  if (!thread || thread.platform !== conv.channel) return null;

  const [inbound] = await executor
    .select({ at: inboundAt })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.visitorId, conv.visitorId),
        eq(conversation.channel, conv.channel),
        eq(message.senderType, "visitor"),
      ),
    );
  const lastInboundAt = inbound?.at ?? null;
  return {
    ...thread,
    lastInboundAt,
    windowOpen: isServiceWindowOpen(lastInboundAt, now),
    windowClosesAt: serviceWindowClosesAt(lastInboundAt),
  };
}
