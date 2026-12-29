/**
 * WhatsApp opt-out / opt-in keywords (issue #66, slice 2).
 *
 * Rule: an inbound message that is exactly an opt-out keyword (after
 * trimming, lower-casing and Arabic letter normalisation) records an opt-out
 * for that contact on that connection; an opt-in keyword lifts it. Any
 * other message changes nothing. An opt-out only blocks business-initiated
 * (template) sends: a later customer message still opens the 24h window for
 * free-form replies, but templates stay refused until the customer sends an
 * opt-in keyword. Both transitions are audited. A keyword message does not
 * start an AI turn (no bot answer to "STOP").
 *
 * Policy (issue #143), per contact AND connected number:
 * - Opt out: STOP / UNSUBSCRIBE / إيقاف / الغاء / إلغاء الاشتراك / توقف.
 *   Refused from then on: every template (the only business-initiated
 *   message type: Meta allows nothing else outside the 24h window), at
 *   queue time and again right before the request.
 * - Still allowed: ANY free-form message while the customer service window
 *   (opened by the customer's own last message, the STOP included) is open:
 *   AI and staff replies, and system notices such as appointment updates.
 *   The code does not judge content: a staff member could still type a
 *   promotion inside the window. That is this project's reading of Meta's
 *   rules (window messages answer the customer), not a Meta quote: Meta
 *   says only that the window allows free-form "service messages ... in
 *   response to a WhatsApp user's message" and that businesses must "honor"
 *   opt-out requests.
 *   https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages
 *   https://developers.facebook.com/documentation/business-messaging/whatsapp/getting-opt-in
 * - Opt back in: only an explicit START / SUBSCRIBE / ابدأ / اشترك /
 *   اشتراك. Any other new inbound message reopens the window but does NOT
 *   lift the opt-out (writing to ask a question is not consent to marketing).
 */
import { and, eq, sql } from "@workspace/db";
import {
  contact,
  conversation,
  message,
  whatsappOptOut,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { recordAuditEvent } from "../audit/service";

import type { AuditTx } from "../audit/service";
import type { SQL } from "@workspace/db";

/** Normalised forms (see `normalizeKeyword`); edit here to extend. */
export const OPT_OUT_KEYWORDS: readonly string[] = [
  "stop",
  "unsubscribe",
  "الغاء",
  "الغاء الاشتراك",
  "ايقاف",
  "توقف",
];
export const OPT_IN_KEYWORDS: readonly string[] = [
  "start",
  "subscribe",
  "اشتراك",
  "اشترك",
  "ابدا",
];

// Arabic diacritics and tatweel; trailing punctuation the customer may add.
const ARABIC_MARKS = /[ً-ٰٟـ]/g;
const EDGE_PUNCTUATION = /^[\s.!،,؟?]+|[\s.!،,؟?]+$/g;

export function normalizeKeyword(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(ARABIC_MARKS, "")
    .replace(/[أإآ]/g, "ا")
    .replace(EDGE_PUNCTUATION, "")
    .replace(/\s+/g, " ");
}

/**
 * "ابدأ" (start) and "أبدًا" (never) normalise to the same letters; only the
 * spelling with the final hamza is the opt-in, so "never" never opts back in.
 */
function isHamzaSafe(text: string, word: string): boolean {
  if (word !== "ابدا") return true;
  return text
    .normalize("NFC")
    .replace(ARABIC_MARKS, "")
    .replace(EDGE_PUNCTUATION, "")
    .endsWith("بدأ");
}

export type OptKeyword = "opt_out" | "opt_in";

export function classifyOptKeyword(
  text: string,
  lists: { optOut: readonly string[]; optIn: readonly string[] } = {
    optOut: OPT_OUT_KEYWORDS,
    optIn: OPT_IN_KEYWORDS,
  },
): OptKeyword | null {
  // Long messages are conversation, never a keyword.
  if (text.length > 40) return null;
  const word = normalizeKeyword(text);
  if (lists.optOut.includes(word)) return "opt_out";
  if (lists.optIn.includes(word) && isHamzaSafe(text, word)) return "opt_in";
  return null;
}

/**
 * Applies an opt keyword from an inbound message. Consent follows Meta's
 * timestamp of the keyword (`eventAt`), not delivery order: see
 * `recordOptOut`. Idempotent, so a redelivered keyword is safe. Returns the
 * transition that happened, or null.
 */
export async function applyOptKeyword(input: {
  workspaceId: string;
  connectionId: string;
  contactId: string;
  messageId: string;
  text: string;
  eventAt: Date;
}): Promise<"opted_out" | "opted_in" | null> {
  const kind = classifyOptKeyword(input.text);
  if (!kind) return null;
  return recordOptOut({
    workspaceId: input.workspaceId,
    connectionId: input.connectionId,
    contactId: input.contactId,
    messageId: input.messageId,
    eventAt: input.eventAt,
    optedOut: kind === "opt_out",
    source: { kind: "keyword", keyword: normalizeKeyword(input.text) },
  });
}

/**
 * What made the consent change: an opt keyword, or a mission reply the
 * model judged an explicit request to stop all messages (issue #653).
 */
export type OptOutSource =
  | { kind: "keyword"; keyword: string }
  | { kind: "mission"; missionId: string };

/**
 * Locks the contact a consent change belongs to and returns its id (#1095).
 * A merge may have replaced the contact since the caller read its id: this
 * waits for it, then follows `currentContact` (the contact of the chat or
 * call the request came from), so the opt-out is not lost. Null: erased.
 */
export async function lockConsentContact(
  tx: AuditTx,
  workspaceId: string,
  contactId: string,
  currentContact: SQL,
): Promise<string | null> {
  let id: string | null = contactId;
  while (id) {
    const [locked] = await tx
      .select({ id: contact.id })
      .from(contact)
      .where(and(eq(contact.id, id), eq(contact.workspaceId, workspaceId)))
      .for("key share");
    if (locked) return locked.id;
    const [current]: { id: string | null }[] = await tx.execute<{
      id: string | null;
    }>(sql`select ${currentContact} as id`);
    id = current?.id === id ? null : (current?.id ?? null);
  }
  return null;
}

/** The contact of the chat a stored message is in, for the lock above. */
export const contactOfMessage = (workspaceId: string, messageId: string) =>
  sql`(select c.contact_id from ${conversation} c join ${message} m on m.conversation_id = c.id where m.id = ${messageId} and c.workspace_id = ${workspaceId})`;

/**
 * Records an opt-out (or opt-in) of a contact on a number from an inbound
 * message. Consent follows Meta's timestamp of that message (`eventAt`),
 * not delivery order: a message older than the stored one is ignored, so a
 * late START never undoes a newer STOP (and an opt-in is recorded even with
 * nothing to lift, so a late older STOP cannot win either). Meta's
 * timestamps have second precision: on a tie a keyword opt-out wins,
 * whatever the delivery order; a mission opt-out (the model's reading of a
 * message, stored with no keyword) never wins a tie, and an opt-in wins a
 * tie against it, so a START at the same second stands in either order.
 * Idempotent. Returns the transition that happened, or null.
 */
export async function recordOptOut(input: {
  workspaceId: string;
  connectionId: string;
  contactId: string;
  messageId: string;
  eventAt: Date;
  optedOut: boolean;
  source: OptOutSource;
}): Promise<"opted_out" | "opted_in" | null> {
  const { optedOut, source } = input;
  const keyword = source.kind === "keyword" ? source.keyword : null;
  // A keyword opt-out wins a tie (keyword vs keyword unchanged).
  const keywordOptOut = optedOut && source.kind === "keyword";

  return db.transaction(async (tx) => {
    const contactId = await lockConsentContact(
      tx,
      input.workspaceId,
      input.contactId,
      contactOfMessage(input.workspaceId, input.messageId),
    );
    if (!contactId) return null;
    // Serialises consent changes of one contact on one number, also before
    // the first row exists, so each transition is read and audited once.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`wa-consent:${input.connectionId}:${contactId}`}))`,
    );
    const scope = and(
      eq(whatsappOptOut.workspaceId, input.workspaceId),
      eq(whatsappOptOut.connectionId, input.connectionId),
      eq(whatsappOptOut.contactId, contactId),
    );
    const [previous] = await tx
      .select({
        optedOut: whatsappOptOut.optedOut,
        eventAt: whatsappOptOut.eventAt,
        keyword: whatsappOptOut.keyword,
      })
      .from(whatsappOptOut)
      .where(scope)
      .limit(1)
      .for("update");
    if (previous) {
      const stored = previous.eventAt.getTime();
      const incoming = input.eventAt.getTime();
      // An opt-in also wins a tie against a mission opt-out.
      const winsTie =
        keywordOptOut ||
        (!optedOut && previous.optedOut && previous.keyword === null);
      if (stored > incoming || (stored === incoming && !winsTie)) return null;
    }

    const written = await tx
      .insert(whatsappOptOut)
      .values({
        workspaceId: input.workspaceId,
        connectionId: input.connectionId,
        contactId,
        optedOut,
        eventAt: input.eventAt,
        keyword,
        sourceMessageId: input.messageId,
      })
      .onConflictDoUpdate({
        target: [whatsappOptOut.connectionId, whatsappOptOut.contactId],
        set: {
          optedOut,
          eventAt: input.eventAt,
          keyword,
          sourceMessageId: input.messageId,
        },
        // Same ordering rule against a concurrent writer.
        setWhere: sql`(${whatsappOptOut.eventAt} < ${input.eventAt.toISOString()}::timestamp or (${whatsappOptOut.eventAt} = ${input.eventAt.toISOString()}::timestamp and (${keywordOptOut} or (${!optedOut} and ${whatsappOptOut.optedOut} and ${whatsappOptOut.keyword} is null)))) and ${whatsappOptOut.workspaceId} = ${input.workspaceId}`,
      })
      .returning({ id: whatsappOptOut.id });
    const changed = (previous?.optedOut ?? false) !== optedOut;
    if (written.length === 0 || !changed) return null;

    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: source.kind === "keyword" ? "webhook" : "system",
        action: optedOut
          ? "whatsapp.contact_opted_out"
          : "whatsapp.contact_opted_in",
        resourceType: "contact",
        resourceId: contactId,
        diff:
          source.kind === "keyword"
            ? {
                connectionId: input.connectionId,
                keyword: source.keyword,
                messageId: input.messageId,
              }
            : {
                connectionId: input.connectionId,
                messageId: input.messageId,
                source: "mission",
                missionId: source.missionId,
              },
      },
      tx,
    );
    return optedOut ? "opted_out" : "opted_in";
  });
}

/**
 * Consent time of a stored inbound message, decided once when it was first
 * stored: Meta's timestamp from that delivery (`providerSentAt`), else our
 * receipt time. Redeliveries never change it.
 */
export function consentTimeOf(stored: {
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}): Date {
  const raw = stored.metadata?.providerSentAt;
  const at = typeof raw === "string" ? new Date(raw) : null;
  return at && !Number.isNaN(at.getTime()) ? at : stored.createdAt;
}
