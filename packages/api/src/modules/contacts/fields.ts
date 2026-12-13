/**
 * Owner-defined contact fields (issue #480): key rules and value checks.
 * Pure, so the rules are unit-tested without a database.
 */

export type ContactFieldType = "text" | "number" | "date" | "select";

export interface ContactFieldDefinition {
  key: string;
  type: ContactFieldType;
  options: readonly string[];
}

/** Lower-case snake case; the CSV column and the JSON key. */
export const FIELD_KEY = /^[a-z][a-z0-9_]{0,39}$/;

/** Built-in columns a custom field may not shadow. */
export const RESERVED_FIELD_KEYS: ReadonlySet<string> = new Set([
  "id",
  "name",
  "email",
  "unverified_email",
  "phone",
  "channel",
  "whatsapp",
  "whatsapp_status",
  "created_at",
  "updated_at",
]);

export const MAX_FIELDS_PER_WORKSPACE = 50;
export const MAX_SELECT_OPTIONS = 50;
export const MAX_FIELD_VALUE_CHARS = 500;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isCalendarDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = [match[1], match[2], match[3]].map(Number);
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() + 1 === month &&
    date.getUTCDate() === day
  );
}

export type FieldValueResult =
  | { ok: true; value: string }
  | { ok: false; code: string };

/**
 * A stored value for one field, from staff input or a CSV cell. Numbers are
 * kept as their canonical text, dates as `YYYY-MM-DD`, a select value must
 * be one of its options. Values are text in `contact.custom_fields`.
 */
export function parseFieldValue(
  field: ContactFieldDefinition,
  raw: string,
): FieldValueResult {
  const value = raw.trim();
  if (value.length > MAX_FIELD_VALUE_CHARS) {
    return { ok: false, code: "contact.field_value_too_long" };
  }
  switch (field.type) {
    case "number": {
      const number = Number(value);
      return value !== "" && Number.isFinite(number)
        ? { ok: true, value: String(number) }
        : { ok: false, code: "contact.field_invalid_number" };
    }
    case "date":
      return isCalendarDate(value)
        ? { ok: true, value }
        : { ok: false, code: "contact.field_invalid_date" };
    case "select":
      return field.options.includes(value)
        ? { ok: true, value }
        : { ok: false, code: "contact.field_invalid_option" };
    case "text":
      return { ok: true, value };
  }
}
