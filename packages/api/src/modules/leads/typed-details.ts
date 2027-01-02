/**
 * The email or phone a customer types while their chat waits for a person.
 * No model runs then, so the text is read by fixed rules: when in doubt
 * nothing is saved, and staff still see the message itself.
 */
import { and, desc, eq } from "@workspace/db";
import { conversation, lead } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";
import {
  normalizeVisitorEmail,
  normalizeVisitorPhone,
  toAsciiDigits,
} from "@workspace/shared/visitor-details";

import { extractEmailCandidates } from "../chat/directives";
import { lockChatAfterContact } from "../privacy/contact-links";
import { upsertConversationLead } from "./service";

/** Details stand in a short message: a pasted page is not searched. */
const MAX_CHARS = 4_000;

/** What may stand between two digits of one number. */
const GAP = "[ \\t\\u00a0().-]{0,2}";

/**
 * A whole number written as a phone: Saudi with its 0 or 966, or any country
 * with + or 00. A bare 5XXXXXXXX can as well be an order number, and digits
 * after other digits a group of a longer one (but "+966 05…" is written).
 */
const PHONE_RE = new RegExp(
  `(?<![\\p{Script=Latin}\\d#_/+=])(?<!\\d[.-])(?<!(?<!\\+96)\\d )(?:` +
    `(?:(?:\\+|00)?${GAP}966${GAP}|0${GAP})(?:5(?:${GAP}\\d){8}|1${GAP}[1-7](?:${GAP}\\d){7})` +
    `|(?:\\+|00)${GAP}(?!966)[1-9](?:${GAP}\\d){7,14}` +
    `)(?![.\\-/]?\\d)`,
  "gu",
);

/** "order number is", "رقم الطلب": right before a number that is no phone. */
const REFERENCE_BEFORE_RE =
  /(?:(?<!\p{L})(?:orders?|invoice|receipt|tracking|shipment|booking|ref(?:erence)?|account|iban|serial|id)|#|طلب\p{L}*|فاتور\p{L}*|شحن\p{L}*|بوليص\p{L}*|تتبع|حجز\p{L}*|حوال\p{L}*|حساب\p{L}*|هوي\p{L}*)(?:[\s:#.-]+|no|number|num|code|id|is|was|رقم\p{L}*|هو|هي){0,8}$/iu;
const CURRENCY = "SAR|SR|USD|\\$|ريال|ر\\.?\\s?س|درهم|دولار";
const CURRENCY_BEFORE_RE = new RegExp(`(?:${CURRENCY})\\s*$`, "iu");
const CURRENCY_AFTER_RE = new RegExp(`^\\s*(?:${CURRENCY})`, "iu");
/** A whole number, then more digits: "+971501234567 10 pm", "… 3 pieces". */
const RUNS_ON_RE = /^(?:\D*\d){10,}[^\d]+\d+$/;
const DATE_RE = /^\d{1,2}[-. ]\d{1,2}[-. ](?:19|20)\d{2}(?!\d)/;

function phonesIn(text: string): string[] {
  return [...text.matchAll(PHONE_RE)].flatMap((match) => {
    const raw = match[0];
    const before = text.slice(Math.max(0, match.index - 40), match.index);
    const after = text.slice(match.index + raw.length).slice(0, 10);
    if (
      DATE_RE.test(raw) ||
      RUNS_ON_RE.test(raw) ||
      REFERENCE_BEFORE_RE.test(before) ||
      CURRENCY_BEFORE_RE.test(before) ||
      CURRENCY_AFTER_RE.test(after)
    ) {
      return [];
    }
    const phone = normalizeVisitorPhone(raw);
    // "0012345678" is a padded number, not a country code after 00.
    return phone && !(raw.startsWith("00") && phone.length < 12) ? [phone] : [];
  });
}

/** The one value in `found`; two different ones leave the choice to staff. */
function only(found: string[]): string | undefined {
  const values = new Set(found);
  return values.size === 1 ? [...values][0] : undefined;
}

export function typedContactDetails(content: string): {
  email?: string;
  phone?: string;
} {
  // A number copied from a phone's contacts carries invisible marks.
  const text = toAsciiDigits(
    content.slice(0, MAX_CHARS).replace(/\p{Cf}/gu, ""),
  );
  const email = only(
    extractEmailCandidates(text).flatMap(
      (raw) => normalizeVisitorEmail(raw) ?? [],
    ),
  );
  const phone = only(phonesIn(text));
  return { ...(email ? { email } : {}), ...(phone ? { phone } : {}) };
}

/**
 * Saves them on the chat's lead (and a new email on its contact), only where
 * nothing is saved yet. A failure never costs the customer their reply.
 */
export async function saveTypedContactDetails(input: {
  workspaceId: string;
  agentId: string;
  conversationId: string;
  content: string;
}): Promise<void> {
  const typed = typedContactDetails(input.content);
  if (!typed.email && !typed.phone) return;
  const { workspaceId, agentId, conversationId } = input;
  try {
    await db.transaction(async (tx) => {
      if (!(await lockChatAfterContact(tx, input))) return;
      const [conv] = await tx
        .select({
          visitorId: conversation.visitorId,
          channel: conversation.channel,
          status: conversation.status,
        })
        .from(conversation)
        .where(
          and(
            eq(conversation.id, conversationId),
            eq(conversation.workspaceId, workspaceId),
            eq(conversation.agentId, agentId),
          ),
        )
        .limit(1);
      if (conv?.status !== "waiting" || conv.channel === "playground") return;
      // An email can carry the business's own details, quoted or in a signature.
      if (conv.channel === "email") return;
      const [saved] = await tx
        .select({ email: lead.email, phone: lead.phone })
        .from(lead)
        .where(
          and(
            eq(lead.workspaceId, workspaceId),
            eq(lead.conversationId, conversationId),
          ),
        )
        .orderBy(desc(lead.createdAt), desc(lead.id))
        .limit(1)
        .for("update");
      const fresh = {
        ...(typed.email && !saved?.email ? { email: typed.email } : {}),
        ...(typed.phone && !saved?.phone ? { phone: typed.phone } : {}),
      };
      if (Object.keys(fresh).length === 0) return;
      await upsertConversationLead(tx, {
        workspaceId,
        agentId,
        conversationId,
        visitorId: conv.visitorId,
        channel: conv.channel,
        lead: fresh,
        capture: { by: "handoff" },
      });
    });
  } catch {
    // The error would quote the details themselves.
    logger.warn({ conversationId }, "Typed contact details were not saved");
  }
}
