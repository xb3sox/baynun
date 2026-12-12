/**
 * The shared limiter of business-initiated WhatsApp sends (campaigns #531,
 * missions #533): how many more may be queued now on one number.
 * - Per number: at most `perConnectionPerMinute` sends in the last minute and
 *   `inFlightPerConnection` still waiting in the outbox.
 * - Meta's messaging limit: unique contacts messaged in a rolling 24h across
 *   the workspace (Meta counts per business portfolio), campaign recipients
 *   and mission contacts together.
 * Exact when the caller holds `lockWhatsAppSends` for the workspace.
 */
import { sql } from "@workspace/db";
import {
  dbClockUtc,
  message,
  mission,
  missionContact,
  whatsappCampaign,
  whatsappCampaignRecipient,
} from "@workspace/db/schema";

import type { AuditTx } from "../audit/service";
import type { SQL } from "@workspace/db";

export interface SendLimits {
  /** Sends per number per minute (room left for replies). */
  perConnectionPerMinute: number;
  /** Business-initiated messages a number may have waiting in the outbox. */
  inFlightPerConnection: number;
}

export const DEFAULT_SEND_LIMITS: SendLimits = {
  perConnectionPerMinute: 300,
  inFlightPerConnection: 100,
};

export type SendWaitReason = "messaging_limit" | "throttled";

const MESSAGING_LIMIT_WINDOW_SECS = 24 * 60 * 60;
/** Sends older than this no longer count as in flight. */
const IN_FLIGHT_WINDOW_SECS = 60 * 60;

/** Serialises campaign and mission dispatch of one workspace. */
export async function lockWhatsAppSends(
  tx: AuditTx,
  workspaceId: string,
  options: { wait: boolean },
): Promise<boolean> {
  const key = `wa-campaign:${workspaceId}`;
  if (options.wait) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
    return true;
  }
  const [lock] = await tx.execute<{ locked: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtext(${key})) as locked`,
  );
  return lock?.locked === true;
}

export async function whatsAppSendAllowance(
  tx: AuditTx,
  input: {
    workspaceId: string;
    connectionId: string;
    /** Null: unlimited. */
    messagingLimit: number | null;
    /** The clock (missions pass theirs); default: the database's. */
    now?: Date;
  },
  limits: SendLimits,
): Promise<{ count: number; limitedBy: SendWaitReason }> {
  const now: SQL = input.now
    ? sql`(${input.now.toISOString()}::timestamptz at time zone 'utc')`
    : dbClockUtc();
  const ago = (secs: number) => sql`${now} - make_interval(secs => ${secs})`;
  const r = whatsappCampaignRecipient;
  const mc = missionContact;
  const sends = sql`(
    select ${r.contactId} as contact_id, ${r.queuedAt} as sent_at,
      ${whatsappCampaign.connectionId} as connection_id, ${message.deliveryStatus} as delivery
    from ${r}
    join ${whatsappCampaign} on ${whatsappCampaign.id} = ${r.campaignId}
    left join ${message} on ${message.id} = ${r.messageId}
    where ${r.workspaceId} = ${input.workspaceId} and ${r.status} = 'queued'
      and ${r.queuedAt} > ${ago(MESSAGING_LIMIT_WINDOW_SECS)}
    union all
    select ${mc.contactId}, ${mc.lastSentAt}, ${mission.connectionId}, ${message.deliveryStatus}
    from ${mc}
    join ${mission} on ${mission.id} = ${mc.missionId}
    left join ${message} on ${message.id} = ${mc.lastMessageId}
    where ${mc.workspaceId} = ${input.workspaceId}
      and ${mission.channel} = 'whatsapp'
      and ${mc.lastSentAt} > ${ago(MESSAGING_LIMIT_WINDOW_SECS)}
  ) sends`;
  const [usage] = await tx.execute<{
    last_minute: number;
    in_flight: number;
    contacts: number;
  }>(sql`
    select
      count(*) filter (where connection_id = ${input.connectionId}
        and sent_at > ${ago(60)})::int as last_minute,
      count(*) filter (where connection_id = ${input.connectionId}
        and sent_at > ${ago(IN_FLIGHT_WINDOW_SECS)} and delivery = 'pending')::int as in_flight,
      count(distinct contact_id)::int as contacts
    from ${sends}
  `);
  const throttle = Math.min(
    limits.perConnectionPerMinute - (usage?.last_minute ?? 0),
    limits.inFlightPerConnection - (usage?.in_flight ?? 0),
  );
  if (input.messagingLimit !== null) {
    const room = input.messagingLimit - (usage?.contacts ?? 0);
    if (room <= throttle) {
      return { count: Math.max(room, 0), limitedBy: "messaging_limit" };
    }
  }
  return { count: Math.max(throttle, 0), limitedBy: "throttled" };
}
