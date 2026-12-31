/**
 * Server-side effects of the directives in one stored assistant message
 * (issue #57). Runs inside the AI-turn transaction that stored the message
 * (`withAiTurnGuard`, conversation row locked), so the effects commit with
 * the message or not at all and happen once per assistant message: the
 * appointment is unique per source message, the lead is one per
 * conversation (updated, never duplicated), and escalation only moves an
 * `active` conversation.
 *
 * Only the MODEL's final output is parsed. Visitor text is never parsed, and
 * lead fields the visitor did not actually write are dropped, so a visitor
 * (or a document) cannot make the model mint a CRM record with invented PII.
 * Appointment fields are grounded the same way (`appointmentFromVisitor`).
 */
import { and, eq } from "@workspace/db";
import { contact, conversation, message } from "@workspace/db/schema";

import { createAppointmentFromDirective } from "../appointments/service";
import { transitionConversation } from "../escalation/handoff";
import { alertHandoff } from "../inbox/alerts";
import { upsertConversationLead } from "../leads/service";
import {
  extractEmailCandidates,
  extractPhoneCandidates,
  isBlankReply,
  isPromptExampleValue,
  parseDirectives,
  promisesBookedSlot,
  toAsciiDigits,
} from "./directives";

import type { AuditTx } from "../audit/service";
import type {
  AppointmentDirective,
  DirectiveAcknowledgements,
  LeadDirective,
  ParsedDirectives,
} from "./directives";

export interface DirectiveOutcome {
  leadId?: string;
  appointmentRequestId?: string;
  escalated?: boolean;
  escalationReason?: string;
  /** Playground turns parse directives but never act on them. */
  simulated?: boolean;
}

const digitsOf = (value: string) => value.replace(/\D/g, "");

/**
 * Keeps only lead fields the visitor actually wrote. Phone and email must
 * match a complete number / address from the visitor's messages, and the
 * visitor's own value is what gets stored (never the model's rewrite).
 */
export function leadFieldsFromVisitor(
  lead: LeadDirective,
  visitorText: string,
): LeadDirective {
  const kept: LeadDirective = {};
  if (
    lead.name &&
    lead.name.length >= 2 &&
    toAsciiDigits(visitorText).toLowerCase().includes(lead.name.toLowerCase())
  ) {
    kept.name = lead.name;
  }
  if (lead.phone) {
    const leadDigits = digitsOf(lead.phone);
    // Same trailing 9 digits: "+966501234567" matches a typed "0501234567".
    const candidates = extractPhoneCandidates(visitorText);
    kept.phone =
      candidates.find((candidate) => digitsOf(candidate) === leadDigits) ??
      candidates.find((candidate) => {
        const digits = digitsOf(candidate);
        const n = Math.min(9, digits.length, leadDigits.length);
        return n >= 7 && digits.slice(-n) === leadDigits.slice(-n);
      });
    if (!kept.phone) delete kept.phone;
  }
  if (lead.email && extractEmailCandidates(visitorText).includes(lead.email)) {
    kept.email = lead.email;
  }
  return kept;
}

/** Lowercase, ASCII digits, Arabic letter variants folded, punctuation as spaces. */
function normalizeForMatch(value: string): string {
  return toAsciiDigits(value.normalize("NFKC"))
    .toLowerCase()
    .replace(/[ً-ْٰـ]/g, "") // harakat, tatweel
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Word form for service matching: Arabic "ال" and English plural "s" dropped. */
function wordStem(word: string): string {
  if (word.startsWith("ال") && word.length > 3) return word.slice(2);
  if (/^[a-z]{4,}s$/.test(word)) return word.slice(0, -1);
  return word;
}

/** Stemmed words of `text`, in order. */
function stemmedWords(text: string): string[] {
  return normalizeForMatch(text).split(" ").filter(Boolean).map(wordStem);
}

/** `needle` occurs as a contiguous run of words in `haystack`. */
function containsWordRun(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0) return false;
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((word, j) => haystack[i + j] === word)) return true;
  }
  return false;
}

/** `now` plus 12 calendar months (29 February clamps to the 28th). */
function twelveMonthsAfter(now: Date): Date {
  const year = now.getUTCFullYear() + 1;
  const month = now.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const limit = new Date(now);
  limit.setUTCFullYear(year, month, Math.min(now.getUTCDate(), lastDay));
  return limit;
}

/**
 * Appointment grounding (issue #201). This is the one place the rule lives.
 * Design: the product never books a slot; every appointment is a REQUEST
 * that staff confirm against the customer's own words. Verifying a model's
 * reading of free text in two languages can never be complete, so the rules
 * are simple and total:
 *
 * - `requestedTimeText`: always the visitor's latest message (trimmed, max
 *   200 chars), whatever the model wrote. The model's paraphrase is never
 *   stored as the customer's words.
 * - `requestedAt`: the model's ISO time, kept only when it parses, is after
 *   `now` (the workspace clock the prompt was given) and at most 12 calendar
 *   months ahead; otherwise null. It is an unverified suggestion: the API
 *   marks it `requestedAtSource: "ai"` and staff must confirm or adjust it.
 * - `service`: kept only when its words occur, in order, within ONE line of
 *   the visitor's messages or of `knowledgeText` (the agent's instructions
 *   plus the retrieved sources the model saw this turn, one per line); case,
 *   digits, Arabic letter variants, the Arabic article and English plural
 *   "s" are normalised; otherwise null.
 * - Any prompt example value or `<placeholder>` is rejected (service, notes).
 */
export function appointmentFromVisitor(
  appt: AppointmentDirective,
  context: {
    visitorText: string;
    latestVisitorMessage: string;
    knowledgeText: string;
    now: Date;
  },
): AppointmentDirective {
  let service: string | undefined;
  if (appt.service && !isPromptExampleValue(appt.service)) {
    const words = stemmedWords(appt.service);
    const lines = [context.visitorText, context.knowledgeText]
      .join("\n")
      .split("\n");
    if (lines.some((line) => containsWordRun(stemmedWords(line), words))) {
      service = appt.service;
    }
  }

  const at = appt.requestedAt;
  return {
    service,
    requestedAt:
      at && at > context.now && at <= twelveMonthsAfter(context.now)
        ? at
        : null,
    requestedTimeText:
      context.latestVisitorMessage.trim().slice(0, 200) || undefined,
    notes: isPromptExampleValue(appt.notes) ? undefined : appt.notes,
  };
}

/**
 * The reply the visitor gets for a directive turn (issues #200, #201).
 *
 * - Appointment request: the visitor ALWAYS gets the deterministic
 *   acknowledgement ("request received, the team will confirm the time")
 *   instead of the model's prose, which could state or promise a time the
 *   AI read wrongly. With a lead too, the lead acknowledgement comes first;
 *   with a handoff, its notice is added. If the model's prose already
 *   streamed (`streamed`: a turn not held back, see `executeGroundedChatTurn`),
 *   the acknowledgement is appended instead.
 * - No appointment request, but the prose promises a booked time
 *   (`promisesBookedSlot`, issue #208): the "times are confirmed by the
 *   team" correction, the same way (replacing, or appended after the
 *   sentences the stream already released).
 * - Otherwise, only a reply with no readable text once directives are
 *   stripped is replaced: a handoff gets the "a teammate will reply" notice
 *   alone; a lead the lead acknowledgement; a directive that carried nothing
 *   usable (malformed token, lead fields the visitor never wrote) the
 *   generic one.
 * - Null keeps the model's reply: readable text without an appointment, or
 *   no output at all.
 *
 * Language: the strings are resolved by the caller, in the agent's
 * configured `branding.language`, else the request locale, else the
 * platform default locale.
 *
 * The directive stream transform calls it once per generation; the gateway
 * reports what was streamed and `executeGroundedChatTurn` stores exactly
 * that, so stream and storage never differ.
 */
export function createReplyResolver(context: {
  acknowledgements: DirectiveAcknowledgements;
  visitorText: string;
  channel: string;
}): (rawModelText: string, streamed: boolean) => string | null {
  const acks = context.acknowledgements;
  const leadAck = (parsed: ParsedDirectives) => {
    if (!parsed.lead) return null;
    const fields = leadFieldsFromVisitor(parsed.lead, context.visitorText);
    // WhatsApp leads always carry the sender's verified number.
    return fields.name ||
      fields.phone ||
      fields.email ||
      context.channel === "whatsapp"
      ? acks.lead
      : null;
  };
  return (raw, streamed) => {
    if (isBlankReply(raw)) return null;
    const parsed = parseDirectives(raw, { timeZone: "UTC" });
    if (parsed.appointment) {
      return [
        leadAck(parsed),
        acks.appointment,
        parsed.escalate ? acks.escalate : null,
      ]
        .filter((part): part is string => part !== null)
        .join(" ");
    }
    // Prose that promises a booked time with no appointment request (#208):
    // the stream never released that sentence; this replaces the held reply
    // or, after released sentences, is appended.
    if (promisesBookedSlot(parsed.visible)) {
      return [
        leadAck(parsed),
        acks.unconfirmedTime,
        parsed.escalate ? acks.escalate : null,
      ]
        .filter((part): part is string => part !== null)
        .join(" ");
    }
    if (streamed || !isBlankReply(parsed.visible)) return null;
    // A handoff wins: the teammate who replies takes it from there.
    if (parsed.escalate) return acks.escalate;
    return leadAck(parsed) ?? acks.generic;
  };
}

export async function applyChatDirectives(
  tx: AuditTx,
  input: {
    workspaceId: string;
    agentId: string;
    conversationId: string;
    /** The stored assistant message carrying the directives. */
    messageId: string;
    channel: string;
    timeZone: string;
    parsed: ParsedDirectives;
    /** Everything the visitor wrote in the history the model saw. */
    visitorText: string;
    /** Latest visitor message (lead interest, appointment request text). */
    latestVisitorMessage: string;
    /** Agent instructions + retrieved sources (appointment service check). */
    knowledgeText: string;
    /** The workspace clock the prompt was built with. */
    now: Date;
  },
): Promise<DirectiveOutcome | null> {
  const { parsed } = input;
  if (!parsed.lead && !parsed.appointment && !parsed.escalate) return null;

  // Durable per-message marker: a message whose directives were applied
  // carries `metadata.directives`; a replay is a no-op even if the
  // conversation state changed since (e.g. staff resumed the AI).
  const [stored] = await tx
    .select({ metadata: message.metadata })
    .from(message)
    .where(
      and(
        eq(message.id, input.messageId),
        eq(message.conversationId, input.conversationId),
      ),
    )
    .limit(1)
    .for("update");
  if (!stored || stored.metadata?.directives) return null;
  const markApplied = async (outcome: DirectiveOutcome) => {
    await tx
      .update(message)
      .set({ metadata: { ...stored.metadata, directives: outcome } })
      .where(eq(message.id, input.messageId));
    return outcome;
  };
  if (input.channel === "playground") return markApplied({ simulated: true });

  const [conv] = await tx
    .select({
      visitorId: conversation.visitorId,
      channel: conversation.channel,
      status: conversation.status,
      contactId: conversation.contactId,
      contactPhone: contact.phone,
    })
    .from(conversation)
    .leftJoin(
      contact,
      and(
        eq(contact.id, conversation.contactId),
        eq(contact.workspaceId, input.workspaceId),
      ),
    )
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);
  if (!conv) return null;

  const outcome: DirectiveOutcome = {};
  let contactId = conv.contactId;

  if (parsed.lead) {
    const fields = leadFieldsFromVisitor(parsed.lead, input.visitorText);
    // WhatsApp: the sender's number is the contact's verified phone.
    if (conv.channel === "whatsapp" && conv.contactPhone) {
      fields.phone = conv.contactPhone;
    }
    if (fields.name || fields.phone || fields.email) {
      const { leadId } = await upsertConversationLead(tx, {
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        conversationId: input.conversationId,
        visitorId: conv.visitorId,
        channel: conv.channel,
        lead: fields,
        interest: input.latestVisitorMessage,
        capture: { by: "directive", messageId: input.messageId },
      });
      outcome.leadId = leadId;
      const [linked] = await tx
        .select({ contactId: conversation.contactId })
        .from(conversation)
        .where(
          and(
            eq(conversation.id, input.conversationId),
            eq(conversation.workspaceId, input.workspaceId),
          ),
        )
        .limit(1);
      contactId = linked?.contactId ?? contactId;
    }
  }

  if (parsed.appointment) {
    const id = await createAppointmentFromDirective(tx, {
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      conversationId: input.conversationId,
      contactId,
      sourceMessageId: input.messageId,
      timeZone: input.timeZone,
      appointment: appointmentFromVisitor(parsed.appointment, {
        visitorText: input.visitorText,
        latestVisitorMessage: input.latestVisitorMessage,
        knowledgeText: input.knowledgeText,
        now: input.now,
      }),
    });
    if (id) outcome.appointmentRequestId = id;
  }

  if (parsed.escalate && conv.status === "active") {
    const reason = `model:${parsed.escalate.reason.toLowerCase()}`;
    await transitionConversation(
      {
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
        // Chatwoot conversations are handed to the Chatwoot agents (#525):
        // the bridge opens the conversation there after the turn.
        event: conv.channel === "chatwoot" ? "external_escalate" : "escalate",
        actor: { type: "system" },
        reason,
      },
      tx,
    );
    // The built-in handoff alerts staff itself; Chatwoot's agents are alerted
    // there, and this workspace here.
    if (conv.channel === "chatwoot") {
      await alertHandoff(tx, {
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
        reason,
      });
    }
    outcome.escalated = true;
    outcome.escalationReason = reason;
  }

  return markApplied(outcome);
}
