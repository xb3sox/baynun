/**
 * Contacts list state (issue #480): the rules that narrow the list, in the
 * shape the API validates and stores on a segment. Pure, so it is unit-tested
 * without a browser.
 */

import { formatPhone } from "~/modules/common/records/format";

/** Every channel a contact can come from; the ones for developers last. */
export const CONTACT_CHANNELS = [
  "whatsapp",
  "widget",
  "hosted",
  "email",
  "instagram",
  "messenger",
  "telegram",
  "voice",
  "playground",
  "api",
  "chatwoot",
] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number];

export const FIELD_OPS = ["eq", "contains", "set", "unset"] as const;
export type FieldOp = (typeof FIELD_OPS)[number];

export const FIELD_TYPES = ["text", "number", "date", "select"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export type WhatsAppConsent = "opted_out" | "opted_in" | "unknown" | "none";

/** The server's limits, so the menu never builds a filter it refuses. */
export const MAX_CONDITIONS = 10;
export const MAX_LABELS = 20;

export interface FieldCondition {
  key: string;
  op: FieldOp;
  value?: string;
}

/** Same shape the API validates (and stores on a segment). */
export interface ContactFilter {
  q?: string;
  channel?: ContactChannel;
  labelIds?: string[];
  fields?: FieldCondition[];
  whatsappOptedOut?: boolean;
}

export const needsValue = (op: FieldOp) => op === "eq" || op === "contains";

/** A row of the field conditions while it is being filled in. */
export interface ConditionRow {
  key: string | undefined;
  op: FieldOp;
  value: string;
}

export const EMPTY_CONDITION: ConditionRow = {
  key: undefined,
  op: "eq",
  value: "",
};

/**
 * A number as the lists show it, "+966 50 000 0014", finds the one that is
 * stored without spaces. Any other words stay as typed.
 */
export const compactPhone = (text: string) =>
  /^\+?\d[\d\s()-]*$/.test(text) ? text.replace(/[\s()-]/g, "") : text;

/** A customer may have typed words as their phone: only a number can be called. */
export function callableNumber(
  phone: string | null | undefined,
): string | undefined {
  const number = compactPhone(phone?.trim() ?? "");
  return /^\+?\d+$/.test(number) ? number : undefined;
}

/** The finished conditions only: a half-filled row filters nothing yet. */
export function toConditions(rows: readonly ConditionRow[]): FieldCondition[] {
  return rows.flatMap(({ key, op, value }): FieldCondition[] => {
    if (!key) return [];
    if (!needsValue(op)) return [{ key, op }];
    const text = key === "phone" ? compactPhone(value.trim()) : value.trim();
    return text ? [{ key, op, value: text }] : [];
  });
}

export const toConditionRow = ({
  key,
  op,
  value = "",
}: FieldCondition): ConditionRow => ({ key, op, value });

/** The filter without its empty parts, in one fixed key order. */
export function cleanFilter(filter: ContactFilter): ContactFilter {
  const q = compactPhone(filter.q?.trim() ?? "");
  return {
    ...(q ? { q } : {}),
    ...(filter.channel ? { channel: filter.channel } : {}),
    ...(filter.labelIds?.length ? { labelIds: filter.labelIds } : {}),
    ...(filter.fields?.length ? { fields: filter.fields } : {}),
    ...(filter.whatsappOptedOut === undefined
      ? {}
      : { whatsappOptedOut: filter.whatsappOptedOut }),
  };
}

export const isEmptyFilter = (filter: ContactFilter) =>
  Object.keys(cleanFilter(filter)).length === 0;

/** Labels match any of them and conditions all of them, so order is nothing. */
export function isSameFilter(a: ContactFilter, b: ContactFilter): boolean {
  const canonical = (filter: ContactFilter) => {
    const { labelIds, fields, ...rest } = cleanFilter(filter);
    return JSON.stringify([
      rest,
      labelIds && [...labelIds].sort(),
      fields?.map(({ key, op, value }) => [key, op, value].join("\n")).sort(),
    ]);
  };
  return canonical(a) === canonical(b);
}

/**
 * A column key from a Latin field name: "Loyalty tier" gives `loyalty_tier`.
 * Empty for an Arabic one, or when the key is taken: the admin types it.
 */
export function suggestKey(label: string, taken: readonly string[]): string {
  if (/[^\p{ASCII}]/u.test(label)) return "";
  const key = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[_0-9]+|_+$/g, "")
    .slice(0, 40);
  return taken.includes(key) ? "" : key;
}

export function contactLabel(
  contact: {
    name: string | null;
    phone: string | null;
    email: string | null;
  },
  fallback: string,
): string {
  const phone = contact.phone && formatPhone(contact.phone);
  return contact.name ?? phone ?? contact.email ?? fallback;
}

/** Client-side check before upload; the server enforces the same budget. */
export const MAX_IMPORT_BYTES = 1024 * 1024;

const IMPORT_ERROR_KEYS = {
  "contact.invalid_phone": "invalidPhone",
  "contact.invalid_email": "invalidEmail",
  "contact.import_name_too_long": "nameTooLong",
  "contact.import_missing_identity": "missingIdentity",
  "contact.import_duplicate_in_file": "duplicateInFile",
  "contact.import_conflict": "conflict",
  "contact.field_invalid_number": "invalidNumber",
  "contact.field_invalid_date": "invalidDate",
  "contact.field_invalid_option": "invalidOption",
  "contact.field_value_too_long": "valueTooLong",
  "contact.import_too_large": "tooLarge",
  "contact.import_too_many_rows": "tooManyRows",
  "contact.import_too_many_columns": "tooManyColumns",
  "contact.import_cell_too_long": "cellTooLong",
  "contact.import_unclosed_quote": "unclosedQuote",
  "contact.import_empty": "empty",
  "contact.import_missing_identity_column": "missingIdentityColumn",
  "contact.import_duplicate_column": "duplicateColumn",
  "contact.import_changed": "changed",
} as const;

export type ImportErrorKey =
  | (typeof IMPORT_ERROR_KEYS)[keyof typeof IMPORT_ERROR_KEYS]
  | "generic";

/** Translation key under `contacts.import.errors` for an API error code. */
export const importErrorKey = (code: string | undefined): ImportErrorKey =>
  lookup<ImportErrorKey>(IMPORT_ERROR_KEYS, code) ?? "generic";

const CONTACT_ERROR_KEYS = {
  "contact.phone_taken": "phoneTaken",
  "contact.email_taken": "emailTaken",
  "contact.phone_in_use": "phoneInUse",
  "contact.email_in_use": "emailInUse",
  "contact.invalid_phone": "invalidPhone",
  "contact.invalid_email": "invalidEmail",
  "contact.merge_conflict": "mergeConflict",
  "contact.field_invalid_number": "invalidNumber",
  "contact.field_invalid_date": "invalidDate",
  "contact.field_invalid_option": "invalidOption",
  "contact.field_value_too_long": "valueTooLong",
  "contact.field_options_duplicate": "fieldOptionsDuplicate",
  "contact.field_key_taken": "fieldKeyTaken",
  "contact.field_key_reserved": "fieldKeyReserved",
  "contact.field_limit": "fieldLimit",
  "contact.field_options_required": "fieldOptionsRequired",
  "contact.segment_name_taken": "segmentNameTaken",
  "contact.segment_limit": "segmentLimit",
  "contact.note_not_author": "noteNotAuthor",
} as const;

export type ContactErrorKey =
  (typeof CONTACT_ERROR_KEYS)[keyof typeof CONTACT_ERROR_KEYS];

/** Translation key under `contacts.errors` for an API error code, if any. */
export const contactErrorKey = (
  code: string | undefined,
): ContactErrorKey | undefined =>
  lookup<ContactErrorKey>(CONTACT_ERROR_KEYS, code);

/** Own keys only, so a code such as `constructor` maps to nothing. */
function lookup<T extends string>(
  map: Readonly<Partial<Record<string, T>>>,
  code: string | undefined,
): T | undefined {
  return code !== undefined && Object.hasOwn(map, code) ? map[code] : undefined;
}
