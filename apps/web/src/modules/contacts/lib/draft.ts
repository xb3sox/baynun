/**
 * Editing a contact's details: what is in the fields, what of it to send, and
 * which field a refusal is about. Pure, so it is unit-tested without a browser.
 */

import { RecordsApiError } from "~/modules/common/records/errors";

import { contactErrorKey } from "./state";

import type { ContactPatch } from "./api";
import type { FieldType } from "./state";
import type { ContactDetail } from "./types";

interface ContactDraft {
  name: string;
  phone: string;
  email: string;
  /** Custom fields by key. */
  fields: Readonly<Record<string, string>>;
}

export const draftOf = (
  contact: Pick<ContactDetail, "name" | "phone" | "email" | "customFields">,
): ContactDraft => ({
  name: contact.name ?? "",
  phone: contact.phone ?? "",
  email: contact.email ?? "",
  fields: contact.customFields,
});

const orNull = (value: string) => value.trim() || null;

const isChanged = (value = "", before = "") => value.trim() !== before.trim();

/**
 * Only what this person changed since `start`, the values the fields opened
 * with: a save never puts back what a teammate changed in the meantime.
 */
export function patchOf(draft: ContactDraft, start: ContactDraft) {
  const patch: ContactPatch = {};
  for (const key of ["name", "phone", "email"] as const) {
    if (isChanged(draft[key], start[key])) patch[key] = orNull(draft[key]);
  }
  const customFields = Object.keys(draft.fields)
    .filter((key) => isChanged(draft.fields[key], start.fields[key]))
    .map((key) => [key, orNull(draft.fields[key] ?? "")] as const);
  if (customFields.length > 0) {
    patch.customFields = Object.fromEntries(customFields);
  }
  return patch;
}

/** A field's place in the form: a custom one by its key. */
export type DraftField = "phone" | "email" | `custom:${string}`;

/** The first number field with something else in it, before the server says so. */
export function invalidNumber(
  patch: ContactPatch,
  fields: readonly { key: string; type: FieldType }[],
): DraftField | undefined {
  const field = fields.find(({ key, type }) => {
    const value = patch.customFields?.[key];
    return type === "number" && value && !Number.isFinite(Number(value));
  });
  return field && `custom:${field.key}`;
}

const FIELD_OF_CODE: ReadonlyMap<string, DraftField> = new Map([
  ["contact.phone_taken", "phone"],
  ["contact.phone_in_use", "phone"],
  ["contact.invalid_phone", "phone"],
  ["contact.email_taken", "email"],
  ["contact.email_in_use", "email"],
  ["contact.invalid_email", "email"],
]);

/** The field a refused save is about, when the server names one. */
export function fieldOfError(error: unknown): DraftField | undefined {
  if (!(error instanceof RecordsApiError) || !error.code) return undefined;
  const field = FIELD_OF_CODE.get(error.code);
  if (field) return field;
  // Only the message says which custom field: "Invalid value: loyalty_tier".
  const key = /^Invalid value: (\S+)$/.exec(error.message)?.[1];
  return key && contactErrorKey(error.code) ? `custom:${key}` : undefined;
}
