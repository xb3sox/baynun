/**
 * Contact identity keys (issue #480). One contact per person per workspace:
 * WhatsApp resolves a contact by its phone, the email channel by its trusted
 * address, and imports and staff edits write the same normalised forms, so
 * every channel lands on the same row.
 */
import * as z from "zod";

import { normalizeVisitorPhone } from "@workspace/shared/visitor-details";

const EMAIL = z.email().max(254);

/**
 * `+<digits>`, the form WhatsApp ingest stores (`normalizeWhatsAppPhone`).
 * Spaces, dashes, dots and brackets are dropped; `00` is read as `+`. A
 * number must carry its country code: a local `05...` is refused rather
 * than guessed. Null when it is not a phone number.
 */
export function normalizeContactPhone(raw: string): string | null {
  const compact = raw.trim().replace(/[\s\-.()]/g, "");
  let digits: string;
  if (compact.startsWith("+")) digits = compact.slice(1);
  else if (compact.startsWith("00")) digits = compact.slice(2);
  else if (/^[1-9]/.test(compact)) digits = compact;
  else return null;
  return /^[1-9]\d{5,19}$/.test(digits) ? `+${digits}` : null;
}

/**
 * One spelling of a number, to compare what customers typed when suggesting
 * duplicates (issue #1131): a local `05...` reads as its Saudi `+9665...`.
 * That is a guess, so it never identifies a contact and is never stored.
 */
export function phoneMatchKey(raw: string): string | null {
  return normalizeVisitorPhone(raw) ?? normalizeContactPhone(raw);
}

/** Trimmed and lower-cased (as the email channel stores senders), or null. */
export function normalizeContactEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  return EMAIL.safeParse(email).success ? email : null;
}
