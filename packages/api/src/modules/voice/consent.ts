/**
 * Consent of outbound calls (issue #530). A contact is never called when
 * they opted out on ANY channel: a call ("stop calling me", `voice_opt_out`),
 * WhatsApp (`whatsapp_opt_out`, any number) or Telegram, Messenger and
 * Instagram (`channel_opt_out`, any bot or Page). It is checked when a
 * campaign starts and again right before each call.
 */
import { and, eq, sql } from "@workspace/db";
import {
  channelOptOut,
  voiceCall,
  voiceOptOut,
  whatsappOptOut,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { recordAuditEvent } from "../audit/service";
import {
  classifyOptKeyword,
  lockConsentContact,
  normalizeKeyword,
} from "../whatsapp/opt-out";

import type { SQL } from "@workspace/db";

/** Spoken requests to stop calls, normalised (see `normalizeKeyword`). */
const STOP_CALLING_PHRASES: readonly string[] = [
  "لا تتصل",
  "لا تتصلون",
  "لا تتصلوا",
  "لا تتصلي",
  "لا تكلمني",
  "لا تكلموني",
  "شيل رقمي",
  "شيلوا رقمي",
  "احذف رقمي",
  "احذفوا رقمي",
  "stop calling",
  "don't call",
  "dont call",
  "do not call",
  "remove my number",
];

/** Whether the callee asked to stop calls (a keyword or a stop phrase). */
export function isCallOptOutRequest(utterance: string): boolean {
  if (classifyOptKeyword(utterance) === "opt_out") return true;
  const text = normalizeKeyword(utterance).replace(/[’']/g, "'");
  return STOP_CALLING_PHRASES.some((phrase) => text.includes(phrase));
}

/** SQL: the contact (`contactId`) opted out on some channel. */
export function contactOptedOutSql(workspaceId: string, contactId: SQL): SQL {
  return sql`(exists (select 1 from ${voiceOptOut} v
      where v.workspace_id = ${workspaceId} and v.contact_id = ${contactId} and v.opted_out)
    or exists (select 1 from ${whatsappOptOut} w
      where w.workspace_id = ${workspaceId} and w.contact_id = ${contactId} and w.opted_out)
    or exists (select 1 from ${channelOptOut} c
      where c.workspace_id = ${workspaceId} and c.contact_id = ${contactId} and c.opted_out))`;
}

export async function isContactOptedOut(
  workspaceId: string,
  contactId: string,
): Promise<boolean> {
  const [row] = await db.execute<{ optedOut: boolean }>(
    sql`select ${contactOptedOutSql(workspaceId, sql`${contactId}`)} as "optedOut"`,
  );
  return row?.optedOut === true;
}

/**
 * Records that the contact asked, on a call, to stop calls. Idempotent; an
 * opt-out already stored is kept (its first moment) and audited once.
 * Returns true when the contact was not opted out before.
 */
export async function recordVoiceOptOut(input: {
  workspaceId: string;
  contactId: string;
  callId: string;
  eventAt: Date;
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const contactId = await lockConsentContact(
      tx,
      input.workspaceId,
      input.contactId,
      sql`(select c.contact_id from ${voiceCall} c where c.id = ${input.callId} and c.workspace_id = ${input.workspaceId})`,
    );
    if (!contactId) return false;
    // Serialises consent changes of one contact, also before a row exists.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`voice-consent:${input.workspaceId}:${contactId}`}))`,
    );
    const [previous] = await tx
      .select({ id: voiceOptOut.id, optedOut: voiceOptOut.optedOut })
      .from(voiceOptOut)
      .where(
        and(
          eq(voiceOptOut.workspaceId, input.workspaceId),
          eq(voiceOptOut.contactId, contactId),
        ),
      )
      .limit(1)
      .for("update");
    if (previous?.optedOut) return false;
    await tx
      .insert(voiceOptOut)
      .values({
        workspaceId: input.workspaceId,
        contactId,
        optedOut: true,
        eventAt: input.eventAt,
        source: "call",
        callId: input.callId,
      })
      .onConflictDoUpdate({
        target: [voiceOptOut.workspaceId, voiceOptOut.contactId],
        set: {
          optedOut: true,
          eventAt: input.eventAt,
          source: "call",
          callId: input.callId,
        },
      });
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "system",
        action: "voice.contact_opted_out",
        resourceType: "contact",
        resourceId: contactId,
        diff: { channel: "voice", callId: input.callId },
      },
      tx,
    );
    return true;
  });
}
