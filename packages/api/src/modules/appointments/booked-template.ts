/**
 * "Appointment booked" WhatsApp event template (#532): when the AI records
 * a new appointment request in a WhatsApp conversation, the template the
 * owner mapped to `appointment_booked` on that number goes out through the
 * outbox (see `dispatchWhatsAppEvent` for the opt-in, opt-out and approval
 * rules). Other channels, and numbers without a mapping, send nothing.
 */
import { and, eq, sql } from "@workspace/db";
import { agent, conversation, organization } from "@workspace/db/schema";

import { dispatchWhatsAppEvent } from "../whatsapp/event-templates";
import { formatNoticeTime, resolveNoticeTimeZone } from "./customer-notice";

import type { AuditTx } from "../audit/service";
import type { WhatsAppEventOutcome } from "../whatsapp/event-templates";

export async function sendAppointmentBookedTemplate(
  tx: AuditTx,
  input: {
    workspaceId: string;
    appointmentId: string;
    conversationId: string;
    service: string | null;
    requestedAt: Date | null;
    requestedTimeText: string | null;
    timezone: string;
  },
): Promise<WhatsAppEventOutcome> {
  const [conv] = await tx
    .select({
      language: sql<string | null>`${agent.branding} ->> 'language'`,
      workspaceTimeZone: organization.timeZone,
    })
    .from(conversation)
    .innerJoin(organization, eq(organization.id, conversation.workspaceId))
    .innerJoin(
      agent,
      and(
        eq(agent.id, conversation.agentId),
        eq(agent.workspaceId, input.workspaceId),
      ),
    )
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
        eq(conversation.channel, "whatsapp"),
      ),
    )
    .limit(1);
  if (!conv) return { outcome: "not_configured" };
  const timeZone = resolveNoticeTimeZone(
    input.timezone,
    conv.workspaceTimeZone,
  );

  return dispatchWhatsAppEvent(tx, {
    workspaceId: input.workspaceId,
    event: "appointment_booked",
    eventKey: `appointment_booked:${input.appointmentId}`,
    target: { conversationId: input.conversationId },
    language: conv.language,
    values: ({ language, contactName }) => {
      const when = input.requestedAt
        ? formatNoticeTime(input.requestedAt, language, timeZone)
        : null;
      return {
        customer_name: contactName,
        service: input.service,
        // The customer's own words when the time could not be read.
        time: when?.time ?? input.requestedTimeText,
        zone: when?.zone,
      };
    },
  });
}
