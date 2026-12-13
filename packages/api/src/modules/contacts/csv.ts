/**
 * Contact CSV import and export (issue #480). Pure, so the parser bounds,
 * row checks and formula-injection guard are unit-tested without a database.
 *
 * Import limits follow the knowledge CSV style: a byte budget on the upload,
 * then a row cap and a column cap enforced while parsing, so a hostile file
 * is refused before it is expanded.
 */
import { csvCell, FORMULA_START } from "../inbox/export-format";
import { parseFieldValue } from "./fields";
import { normalizeContactEmail, normalizeContactPhone } from "./identity";

import type { ContactFieldDefinition } from "./fields";

export const MAX_IMPORT_BYTES = 1024 * 1024;
export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_COLUMNS = 60;
export const MAX_IMPORT_CELL_CHARS = 1000;
/** Row problems listed in the response; the count covers all of them. */
export const MAX_REPORTED_ERRORS = 100;
export const MAX_NAME_CHARS = 120;

/** A file the import refuses as a whole (not one bad row). */
export class ContactImportError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ContactImportError";
  }
}

/**
 * RFC 4180 rows: quoted fields may hold commas, quotes ("") and line breaks.
 * Cells are trimmed and blank lines dropped. Throws once the data passes the
 * row, column or cell cap, without reading the rest of the file.
 */
export function parseCsv(input: string): string[][] {
  if (Buffer.byteLength(input, "utf8") > MAX_IMPORT_BYTES) {
    throw new ContactImportError("contact.import_too_large");
  }
  const text = input.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  const endCell = () => {
    if (cell.length > MAX_IMPORT_CELL_CHARS) {
      throw new ContactImportError("contact.import_cell_too_long");
    }
    row.push(cell.trim());
    cell = "";
    if (row.length > MAX_IMPORT_COLUMNS) {
      throw new ContactImportError("contact.import_too_many_columns");
    }
  };
  const endRow = () => {
    endCell();
    if (row.some((value) => value.length > 0)) {
      rows.push(row);
      // Header plus the data rows.
      if (rows.length > MAX_IMPORT_ROWS + 1) {
        throw new ContactImportError("contact.import_too_many_rows");
      }
    }
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      endCell();
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else {
      cell += ch;
    }
  }
  if (inQuotes) throw new ContactImportError("contact.import_unclosed_quote");
  endRow();
  return rows;
}

/** One valid data row, normalised. `customFields` holds non-empty cells. */
export interface ImportRow {
  /** 1-based line number of the data row (the header is row 1). */
  row: number;
  /** A contact id from an export: matches that contact first. */
  id: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  customFields: Record<string, string>;
}

export interface ImportRowError {
  row: number;
  code: string;
  column?: string;
}

export interface ImportPlan {
  rows: ImportRow[];
  errors: ImportRowError[];
  /** Header cells that are neither a built-in nor a custom field (ignored). */
  ignoredColumns: string[];
}

/** Header names per built-in column, English and Arabic (case-insensitive). */
const BUILT_IN_HEADERS: Record<string, "id" | "name" | "email" | "phone"> = {
  id: "id",
  name: "name",
  الاسم: "name",
  اسم: "name",
  phone: "phone",
  الجوال: "phone",
  "رقم الجوال": "phone",
  الهاتف: "phone",
  "رقم الهاتف": "phone",
  email: "email",
  "البريد الإلكتروني": "email",
  البريد: "email",
};

/**
 * Maps the header to `name`, `email` and `phone` (English or Arabic names)
 * and to the workspace's custom fields (by key or label, case-insensitive),
 * then checks every data row. A row needs a phone, an email or an exported
 * contact `id`: that is what matches it to an existing contact (an id that
 * names no contact leaves the row needing a phone or email, checked on
 * import). The `unverified_email` column of an export is ignored: a
 * self-reported address never becomes an identity key. A phone, email or id
 * repeated in the file is refused after its first row.
 */
export function planContactImport(
  rows: readonly (readonly string[])[],
  fields: readonly (ContactFieldDefinition & { label?: string })[],
): ImportPlan {
  const [header, ...data] = rows;
  if (!header) throw new ContactImportError("contact.import_empty");
  const byHeader = new Map<string, ContactFieldDefinition>();
  for (const field of fields) {
    if (field.label) byHeader.set(field.label.trim().toLowerCase(), field);
  }
  for (const field of fields) byHeader.set(field.key, field);
  const names = header.map((cell) => cell.trim().toLowerCase());
  // Each column: a built-in name, a custom field key, or null (ignored).
  const columns = names.map(
    (name) => BUILT_IN_HEADERS[name] ?? byHeader.get(name)?.key ?? null,
  );
  if (!columns.some((column) => column === "email" || column === "phone")) {
    throw new ContactImportError("contact.import_missing_identity_column");
  }
  const seen = new Set<string>();
  for (const column of columns) {
    if (column && seen.has(column)) {
      throw new ContactImportError("contact.import_duplicate_column");
    }
    if (column) seen.add(column);
  }
  const ignoredColumns = names.filter(
    (name, index) => name && columns[index] === null,
  );
  const byKey = new Map(fields.map((field) => [field.key, field]));

  const plan: ImportPlan = { rows: [], errors: [], ignoredColumns };
  const ids = new Set<string>();
  const phones = new Set<string>();
  const emails = new Set<string>();
  for (const [index, cells] of data.entries()) {
    const rowNumber = index + 2;
    const fail = (code: string, column?: string) => {
      plan.errors.push({ row: rowNumber, code, ...(column ? { column } : {}) });
    };
    const out: ImportRow = {
      row: rowNumber,
      id: null,
      name: null,
      email: null,
      phone: null,
      customFields: {},
    };
    let valid = true;
    for (const [col, column] of columns.entries()) {
      const value = unguardCell((cells[col] ?? "").trim());
      if (!value || !column) continue;
      if (column === "id") {
        out.id = value;
      } else if (column === "name") {
        if (value.length > MAX_NAME_CHARS) {
          fail("contact.import_name_too_long", column);
          valid = false;
        } else out.name = value;
      } else if (column === "email") {
        out.email = normalizeContactEmail(value);
        if (!out.email) {
          fail("contact.invalid_email", column);
          valid = false;
        }
      } else if (column === "phone") {
        out.phone = normalizeContactPhone(value);
        if (!out.phone) {
          fail("contact.invalid_phone", column);
          valid = false;
        }
      } else {
        const field = byKey.get(column);
        if (!field) continue;
        const parsed = parseFieldValue(field, value);
        if (parsed.ok) out.customFields[field.key] = parsed.value;
        else {
          fail(parsed.code, column);
          valid = false;
        }
      }
    }
    if (!valid) continue;
    if (!out.email && !out.phone && !out.id) {
      fail("contact.import_missing_identity");
      continue;
    }
    if (
      (out.id && ids.has(out.id)) ||
      (out.phone && phones.has(out.phone)) ||
      (out.email && emails.has(out.email))
    ) {
      fail("contact.import_duplicate_in_file");
      continue;
    }
    if (out.id) ids.add(out.id);
    if (out.phone) phones.add(out.phone);
    if (out.email) emails.add(out.email);
    plan.rows.push(out);
  }
  return plan;
}

/**
 * Undoes the export's formula guard: `'+9665...` (as `csvCell` wrote it) is
 * read back as `+9665...`, so an exported file re-imports unchanged.
 */
function unguardCell(value: string): string {
  return value.startsWith("'") && FORMULA_START.test(value.slice(1))
    ? value.slice(1).trim()
    : value;
}

export interface ExportContact {
  id: string;
  name: string | null;
  email: string | null;
  /** False for a visitor's self-reported address (`unverified_email`). */
  emailTrusted: boolean;
  phone: string | null;
  channel: string | null;
  whatsappStatus: string;
  createdAt: Date;
  customFields: Record<string, string>;
}

export const CONTACT_CSV_HEADER = [
  "id",
  "name",
  "email",
  "unverified_email",
  "phone",
  "channel",
  "whatsapp_status",
  "created_at",
] as const;

/**
 * CSV with a UTF-8 byte-order mark (Arabic names open correctly in
 * spreadsheet apps), CRLF line endings, and every cell through the
 * formula-injection guard. Custom fields follow the built-in columns, in the
 * workspace's field order; the header re-imports as is. Only a trusted
 * address goes in `email` (the column an import trusts); a visitor's
 * self-reported one goes in `unverified_email`, which an import ignores, so
 * a round trip never turns it into an identity key.
 */
export function toContactsCsv(
  fieldKeys: readonly string[],
  contacts: readonly ExportContact[],
): string {
  const lines = [
    [...CONTACT_CSV_HEADER, ...fieldKeys].map(csvCell).join(","),
    ...contacts.map((c) =>
      [
        c.id,
        c.name,
        c.emailTrusted ? c.email : null,
        c.emailTrusted ? null : c.email,
        c.phone,
        c.channel,
        c.whatsappStatus,
        c.createdAt.toISOString(),
        ...fieldKeys.map((key) => c.customFields[key] ?? ""),
      ]
        .map(csvCell)
        .join(","),
    ),
  ];
  return `﻿${lines.join("\r\n")}\r\n`;
}
