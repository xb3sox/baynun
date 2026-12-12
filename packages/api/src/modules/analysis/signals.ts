/**
 * What the database knows about how a conversation went (issue #607): a
 * person took part, an appointment request or a lead was captured. Read by
 * the analysis job (the outcome) and the resolution report (the strict AI
 * resolution rate), so both use one definition.
 */
import { and, eq, inArray, sql } from "@workspace/db";
import {
  appointmentRequest,
  conversation,
  lead,
  message,
} from "@workspace/db/schema";

import { SYSTEM_MESSAGES } from "../escalation/system-messages";

import type { AuditTx } from "../audit/service";
import type { OutcomeSignals } from "./outcome";
import type { Column, SQL } from "@workspace/db";

/** The `system` messages of a handoff to a person. */
const HANDOFF_SYSTEM_MESSAGES = [
  SYSTEM_MESSAGES.escalate,
  SYSTEM_MESSAGES.external_escalate,
  SYSTEM_MESSAGES.takeover,
  SYSTEM_MESSAGES.reopen_merged,
];

/**
 * A person took part in the conversation: a handoff, or a staff reply (a
 * user's `human` message; automatic appointment notices and campaign
 * messages are not replies, as in the team report).
 */
export const humanTookPartSql = (conversationId: Column | string): SQL =>
  sql`exists (select 1 from ${message}
    where ${message.conversationId} = ${conversationId}
      and ((${message.senderType} = 'system'
          and ${inArray(message.content, HANDOFF_SYSTEM_MESSAGES)})
        or (${message.senderType} = 'human'
          and ${message.senderRef} is not null
          and (${message.metadata} -> 'appointmentNotice') is null
          and (${message.metadata} -> 'campaignId') is null)))`;

/** The database signals of one conversation (the refusal comes from its transcript). */
export async function loadOutcomeSignals(
  tx: AuditTx,
  input: { workspaceId: string; conversationId: string },
): Promise<Omit<OutcomeSignals, "lastReplyRefused">> {
  const [row] = await tx
    .select({
      humanInvolved: humanTookPartSql(input.conversationId).mapWith(Boolean),
      appointmentRequested: sql`exists (select 1 from ${appointmentRequest}
        where ${and(
          eq(appointmentRequest.conversationId, input.conversationId),
          eq(appointmentRequest.workspaceId, input.workspaceId),
        )})`.mapWith(Boolean),
      leadCaptured: sql`exists (select 1 from ${lead}
        where ${and(
          eq(lead.conversationId, input.conversationId),
          eq(lead.workspaceId, input.workspaceId),
        )})`.mapWith(Boolean),
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    );
  return {
    humanInvolved: row?.humanInvolved ?? false,
    appointmentRequested: row?.appointmentRequested ?? false,
    // A lead row, not `conversation.lead_captured`: a pre-chat email sets
    // that on every conversation that asks for one.
    leadCaptured: row?.leadCaptured ?? false,
  };
}
