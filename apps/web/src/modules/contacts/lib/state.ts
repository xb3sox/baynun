/**
 * Contacts page state (issue #480): the filter the toolbar builds, and the
 * labels the page shows. Pure, so it is unit-tested without a browser.
 */

export const CONTACT_CHANNELS = [
  "widget",
  "whatsapp",
  "email",
  "hosted",
  "api",
  "playground",
] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number];

export const FIELD_OPS = ["eq", "contains", "set", "unset"] as const;
export type FieldOp = (typeof FIELD_OPS)[number];

export const FIELD_TYPES = ["text", "number", "date", "select"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export type WhatsAppConsent = "opted_out" | "opted_in" | "unknown" | "none";

/** Same shape the API validates (and stores on a segment). */
export interface ContactFilter {
  q?: string;
  channel?: ContactChannel;
  labelIds?: string[];
  fields?: Array<{ key: string; op: FieldOp; value?: string }>;
  whatsappOptedOut?: boolean;
}

/** What the toolbar holds; empty parts are dropped from the filter. */
export interface FilterDraft {
  search: string;
  channel: ContactChannel | undefined;
  labelId: string | undefined;
  fieldKey: string | undefined;
  fieldOp: FieldOp;
  fieldValue: string;
  optedOut: boolean | undefined;
}

export const EMPTY_DRAFT: FilterDraft = {
  search: "",
  channel: undefined,
  labelId: undefined,
  fieldKey: undefined,
  fieldOp: "eq",
  fieldValue: "",
  optedOut: undefined,
};

const needsValue = (op: FieldOp) => op === "eq" || op === "contains";

export function toContactFilter(draft: FilterDraft): ContactFilter {
  const search = draft.search.trim();
  const value = draft.fieldValue.trim();
  const field =
    draft.fieldKey && (!needsValue(draft.fieldOp) || value)
      ? {
          key: draft.fieldKey,
          op: draft.fieldOp,
          ...(needsValue(draft.fieldOp) ? { value } : {}),
        }
      : undefined;
  return {
    ...(search ? { q: search } : {}),
    ...(draft.channel ? { channel: draft.channel } : {}),
    ...(draft.labelId ? { labelIds: [draft.labelId] } : {}),
    ...(field ? { fields: [field] } : {}),
    ...(draft.optedOut !== undefined
      ? { whatsappOptedOut: draft.optedOut }
      : {}),
  };
}

export const isEmptyFilter = (filter: ContactFilter) =>
  Object.keys(filter).length === 0;

/** The toolbar state of a saved segment (its first label and condition). */
export function draftOf(filter: ContactFilter): FilterDraft {
  const field = filter.fields?.[0];
  return {
    search: filter.q ?? "",
    channel: filter.channel,
    labelId: filter.labelIds?.[0],
    fieldKey: field?.key,
    fieldOp: field?.op ?? "eq",
    fieldValue: field?.value ?? "",
    optedOut: filter.whatsappOptedOut,
  };
}

export function contactLabel(
  contact: {
    name: string | null;
    phone: string | null;
    email: string | null;
  },
  fallback: string,
): string {
  return contact.name ?? contact.phone ?? contact.email ?? fallback;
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
