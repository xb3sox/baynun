/**
 * Editing a lead's details: what is in the fields, what of it to send, and
 * what would be refused. Pure, so it is unit-tested without a browser.
 */

import * as z from "zod";

import type { LeadPatch } from "./api";
import type { LeadDetail } from "./types";

export const LEAD_FIELDS = [
  "name",
  "phone",
  "email",
  "company",
  "interest",
] as const;

export type LeadField = (typeof LEAD_FIELDS)[number];
export type LeadDraft = Readonly<Record<LeadField, string>>;
/** Nobody left to call or write to, or an email that is none. */
export type LeadMistake = "identity" | "email";

export const draftOf = (lead: Pick<LeadDetail, LeadField>): LeadDraft => ({
  name: lead.name ?? "",
  phone: lead.phone ?? "",
  email: lead.email ?? "",
  company: lead.company ?? "",
  interest: lead.interest ?? "",
});

/**
 * Only what this person changed since `start`, the values the fields opened
 * with: a save never puts back what a teammate changed in the meantime.
 */
export function patchOf(draft: LeadDraft, start: LeadDraft) {
  const patch: Pick<LeadPatch, LeadField> = {};
  for (const field of LEAD_FIELDS) {
    const value = draft[field].trim();
    if (value !== start[field].trim()) patch[field] = value || null;
  }
  return patch;
}

/** Whether a change is about the details, not the status or the notes. */
export const hasDetails = (patch: LeadPatch) =>
  LEAD_FIELDS.some((field) => field in patch);

const isEmail = (value: string) => z.email().safeParse(value).success;

/** What the server would refuse, so it is said before anything is sent. */
export function mistakeIn(
  draft: LeadDraft,
  start: LeadDraft,
): LeadMistake | undefined {
  const [name, phone, email] = [draft.name, draft.phone, draft.email].map(
    (value) => value.trim(),
  );
  if (!name && !phone && !email) return "identity";
  const isNewEmail = email && email !== start.email.trim();
  return isNewEmail && !isEmail(email) ? "email" : undefined;
}
