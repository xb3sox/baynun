/**
 * WhatsApp threads: one per (connection, contact), so two business numbers
 * of one workspace never share history or handoff state. Shared by inbound
 * delivery (`service.ts`) and campaign sends (`campaigns.ts`), so a reply to
 * a campaign lands in the thread that holds the campaign message: within the
 * campaign reply window, not only the 24h thread continuity. Likewise a
 * thread that holds a mission's follow-up (#533) is kept while that
 * contact's mission is still open.
 */
import {
  and,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from "@workspace/db";
import {
  conversation,
  dbClockUtc,
  message,
  missionContact,
  whatsappCampaignRecipient,
} from "@workspace/db/schema";

import { whatsappThreadKey } from "./window";

import type { AuditTx } from "../audit/service";
import type { SQL } from "@workspace/db";

/** A closed thread younger than this is continued (and reopened). */
export const THREAD_CONTINUITY_MS = 24 * 60 * 60 * 1000;

/** A customer message this long after a campaign send counts as a reply. */
export const CAMPAIGN_REPLY_WINDOW_MS = 7 * 24 * 60 * 60_000;

/**
 * A campaign recipient row (joined to its message) the contact may still be
 * answering: queued on this contact, delivered to them, within the reply
 * window. Shared by reply counting and thread continuity.
 */
export function awaitingCampaignReply(
  workspaceId: string,
  contactId: string,
): SQL | undefined {
  const r = whatsappCampaignRecipient;
  return and(
    eq(r.workspaceId, workspaceId),
    eq(r.contactId, contactId),
    eq(r.status, "queued"),
    gt(
      r.queuedAt,
      sql`${dbClockUtc()} - make_interval(secs => ${CAMPAIGN_REPLY_WINDOW_MS / 1000})`,
    ),
    inArray(message.deliveryStatus, ["sent", "delivered", "read"]),
  );
}

/**
 * The contact's thread on this connection and its agent: the latest one that
 * is still open, closed less than 24h ago, or holding a campaign message the
 * contact has not answered yet (within the reply window); otherwise a new
 * one with `newStatus`. A transaction-scoped advisory lock serialises
 * concurrent callers (inbound deliveries, campaign sends) on the same thread
 * across instances.
 */
export async function findOrCreateWhatsAppThread(
  tx: AuditTx,
  conn: { id: string; workspaceId: string; agentId: string },
  contactId: string,
  options: { newStatus?: "active" | "closed" } = {},
): Promise<{ id: string; created: boolean }> {
  const threadKey = whatsappThreadKey(conn.id, contactId);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${threadKey}))`);
  const continuityStart = new Date(Date.now() - THREAD_CONTINUITY_MS);
  const r = whatsappCampaignRecipient;
  const unansweredCampaignMessage = exists(
    tx
      .select({ one: sql`1` })
      .from(r)
      .innerJoin(message, eq(message.id, r.messageId))
      .where(
        and(
          awaitingCampaignReply(conn.workspaceId, contactId),
          isNull(r.repliedAt),
          eq(message.conversationId, conversation.id),
        ),
      ),
  );
  const openMissionThread = exists(
    tx
      .select({ one: sql`1` })
      .from(missionContact)
      .where(
        and(
          eq(missionContact.workspaceId, conn.workspaceId),
          eq(missionContact.contactId, contactId),
          eq(missionContact.conversationId, conversation.id),
          inArray(missionContact.status, ["active", "awaiting_approval"]),
        ),
      ),
  );
  const [open] = await tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, conn.workspaceId),
        eq(conversation.contactId, contactId),
        eq(conversation.visitorId, threadKey),
        eq(conversation.agentId, conn.agentId),
        eq(conversation.channel, "whatsapp"),
        or(
          ne(conversation.status, "closed"),
          gt(conversation.lastMessageAt, continuityStart),
          unansweredCampaignMessage,
          openMissionThread,
        ),
      ),
    )
    // A conversation merged into another (#518) only takes the message when
    // no unmerged one qualifies.
    .orderBy(
      desc(sql`${conversation.mergedIntoId} is null`),
      desc(conversation.lastMessageAt),
    )
    .limit(1);
  if (open) return { id: open.id, created: false };

  const [created] = await tx
    .insert(conversation)
    .values({
      workspaceId: conn.workspaceId,
      agentId: conn.agentId,
      contactId,
      visitorId: threadKey,
      channel: "whatsapp",
      status: options.newStatus ?? "active",
      handlingMode: "ai",
    })
    .returning({ id: conversation.id });
  if (!created) throw new Error("WhatsApp conversation could not be created");
  return { id: created.id, created: true };
}
