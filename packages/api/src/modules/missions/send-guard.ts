/**
 * Send-time rules of mission messages (issue #533), checked by the WhatsApp
 * outbox, and the Telegram and Meta pushes (issue #648), right before the
 * request: a mission message waits in the bulk lane
 * (behind every reply), so by the time it is claimed the mission may be
 * cancelled, the contact finished (goal, decline, opt-out), quiet hours
 * begun, or the message stale. Such a message is never sent.
 */
import { and, eq, sql } from "@workspace/db";
import {
  channelOptOut,
  conversation,
  message,
  mission,
  missionContact,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { nextSendTime } from "./quiet-hours";

/** A queued mission message older than this is dropped, not sent late. */
export const MISSION_SEND_BY_MS = 60 * 60_000;

export const MISSION_BLOCK_MESSAGES = {
  mission_stopped: "The mission was cancelled or stopped before sending",
  mission_contact_closed:
    "The contact's mission ended (goal, decline or opt-out) before sending",
  mission_contact_opted_out:
    "The contact opted out on this bot or Page before sending",
  mission_quiet_hours: "The mission's quiet hours began before sending",
  mission_send_expired: "The mission message waited too long to be sent",
} as const;

export type MissionBlockCode = keyof typeof MISSION_BLOCK_MESSAGES;

/** A claimed reply's block, without a query for non-mission replies. */
export function missionReplyBlock(reply: {
  id: string;
  metadata: Record<string, unknown> | null;
}): Promise<MissionBlockCode | null> {
  return typeof reply.metadata?.missionId === "string"
    ? missionSendBlock(reply.id)
    : Promise.resolve(null);
}

/** Null when the message is no mission message or may still go out. */
export async function missionSendBlock(
  messageId: string,
  now: Date = new Date(),
): Promise<MissionBlockCode | null> {
  const [row] = await db
    .select({
      missionId: sql<string | null>`${message.metadata} ->> 'missionId'`,
      sendBy: sql<string | null>`${message.metadata} ->> 'missionSendBy'`,
      workspaceId: conversation.workspaceId,
      contactId: conversation.contactId,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(eq(message.id, messageId))
    .limit(1);
  if (!row?.missionId) return null;
  const [parent] = await db
    .select()
    .from(mission)
    .where(
      and(
        eq(mission.id, row.missionId),
        eq(mission.workspaceId, row.workspaceId),
      ),
    )
    .limit(1);
  if (!parent || parent.status !== "running") return "mission_stopped";
  const [contactRow] = row.contactId
    ? await db
        .select({ status: missionContact.status })
        .from(missionContact)
        .where(
          and(
            eq(missionContact.missionId, parent.id),
            eq(missionContact.workspaceId, row.workspaceId),
            eq(missionContact.contactId, row.contactId),
          ),
        )
        .limit(1)
    : [];
  if (
    !contactRow ||
    (contactRow.status !== "active" &&
      contactRow.status !== "awaiting_approval")
  ) {
    return "mission_contact_closed";
  }
  // Telegram, Messenger, Instagram: a STOP since it was queued (#648).
  // WhatsApp's outbox checks its own opt-out list.
  if (parent.channel !== "whatsapp" && row.contactId) {
    const [optOut] = await db
      .select({ id: channelOptOut.id })
      .from(channelOptOut)
      .where(
        and(
          eq(channelOptOut.workspaceId, row.workspaceId),
          eq(channelOptOut.channel, parent.channel),
          sql`coalesce(${channelOptOut.telegramChannelId}, ${channelOptOut.metaChannelId}) = ${parent.telegramChannelId ?? parent.metaChannelId}`,
          eq(channelOptOut.contactId, row.contactId),
          eq(channelOptOut.optedOut, true),
        ),
      )
      .limit(1);
    if (optOut) return "mission_contact_opted_out";
  }
  const sendBy = row.sendBy ? Date.parse(row.sendBy) : Number.NaN;
  if (!Number.isNaN(sendBy) && now.getTime() > sendBy) {
    return "mission_send_expired";
  }
  const allowed = nextSendTime(now, {
    start: parent.quietStart,
    end: parent.quietEnd,
    timeZone: parent.timezone,
  });
  return allowed > now ? "mission_quiet_hours" : null;
}
