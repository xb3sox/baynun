import { formatPhone } from "~/modules/common/records/format";

import type { LeadSummary } from "./types";
import type { StatusTone } from "~/modules/common/records/status-badge";

export type LeadStatus = LeadSummary["status"];

export const LEAD_STATUSES = [
  "new",
  "contacted",
  "qualified",
  "converted",
  "lost",
] as const satisfies readonly LeadStatus[];

/** Amber waits for a person: only a new lead does. A lost one is no failure. */
const STATUS_TONE = {
  new: "warning",
  contacted: "info",
  qualified: "info",
  converted: "success",
  lost: "neutral",
} satisfies Record<LeadStatus, StatusTone>;

export function leadStatusTone(status: LeadStatus): StatusTone {
  return STATUS_TONE[status];
}

/** Name, then company, email, phone, and finally the fallback. */
export function leadLabel(
  lead: {
    name: string | null;
    company: string | null;
    email: string | null;
    phone: string | null;
  },
  fallback: string,
): string {
  return (
    lead.name?.trim() ||
    lead.company?.trim() ||
    lead.email?.trim() ||
    formatPhone(lead.phone?.trim() ?? "") ||
    fallback
  );
}

const PREVIEW_MAX = 90;

/** One-line preview of what the lead wants: interest first, else notes. */
export function leadPreview(lead: {
  interest: string | null;
  notes: string | null;
}): string | null {
  const text = (lead.interest?.trim() || lead.notes?.trim() || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  const chars = Array.from(text);
  return chars.length > PREVIEW_MAX
    ? `${chars.slice(0, PREVIEW_MAX).join("").trimEnd()}…`
    : text;
}

/** Notes as the API stores them: trimmed, with an empty value meaning none. */
export function normalizeNotes(value: string): string | null {
  return value.trim() || null;
}

export function notesChanged(draft: string, saved: string | null): boolean {
  return normalizeNotes(draft) !== normalizeNotes(saved ?? "");
}
