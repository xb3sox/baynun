import { describe, expect, it } from "vitest";

import {
  CONTACT_CSV_HEADER,
  ContactImportError,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  parseCsv,
  planContactImport,
  toContactsCsv,
} from "./csv";
import { parseFieldValue, RESERVED_FIELD_KEYS } from "./fields";
import { normalizeContactEmail, normalizeContactPhone } from "./identity";

import type { ContactFieldDefinition } from "./fields";

const FIELDS: ContactFieldDefinition[] = [
  { key: "city", type: "text", options: [] },
  { key: "orders", type: "number", options: [] },
  { key: "birthday", type: "date", options: [] },
  { key: "tier", type: "select", options: ["gold", "silver"] },
];

function importError(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof ContactImportError ? error.code : "other";
  }
}

describe("contact identity keys", () => {
  it("stores phones as +digits, the WhatsApp ingest form", () => {
    expect(normalizeContactPhone("+966 50 123 4567")).toBe("+966501234567");
    expect(normalizeContactPhone("00966-50-123-4567")).toBe("+966501234567");
    expect(normalizeContactPhone("966501234567")).toBe("+966501234567");
    expect(normalizeContactPhone("(+1) 202.555.0100")).toBe("+12025550100");
  });

  it("refuses local numbers and text instead of guessing a country", () => {
    expect(normalizeContactPhone("0501234567")).toBeNull();
    expect(normalizeContactPhone("12345")).toBeNull();
    expect(normalizeContactPhone("+966abc")).toBeNull();
    expect(normalizeContactPhone("=1+2")).toBeNull();
  });

  it("lower-cases emails and refuses non-addresses", () => {
    expect(normalizeContactEmail("  Sara@Example.COM ")).toBe(
      "sara@example.com",
    );
    expect(normalizeContactEmail("not-an-email")).toBeNull();
  });
});

describe("custom field values", () => {
  const [text, number, date, select] = FIELDS as [
    ContactFieldDefinition,
    ContactFieldDefinition,
    ContactFieldDefinition,
    ContactFieldDefinition,
  ];

  it("checks each type", () => {
    expect(parseFieldValue(text, " الرياض ")).toEqual({
      ok: true,
      value: "الرياض",
    });
    expect(parseFieldValue(number, "12.50")).toEqual({
      ok: true,
      value: "12.5",
    });
    expect(parseFieldValue(number, "12abc")).toMatchObject({ ok: false });
    expect(parseFieldValue(date, "2026-02-28")).toMatchObject({ ok: true });
    expect(parseFieldValue(date, "2026-02-30")).toMatchObject({ ok: false });
    expect(parseFieldValue(select, "gold")).toMatchObject({ ok: true });
    expect(parseFieldValue(select, "bronze")).toEqual({
      ok: false,
      code: "contact.field_invalid_option",
    });
    expect(parseFieldValue(text, "x".repeat(501))).toMatchObject({
      ok: false,
    });
  });
});

describe("CSV parser bounds", () => {
  it("reads quoted cells with commas, quotes and line breaks", () => {
    expect(parseCsv('﻿name,phone\r\n"Doe, ""J""","+966\n500"\n\n')).toEqual([
      ["name", "phone"],
      ['Doe, "J"', "+966\n500"],
    ]);
  });

  it("refuses a file over the byte budget before parsing it", () => {
    expect(importError(() => parseCsv("a".repeat(MAX_IMPORT_BYTES + 1)))).toBe(
      "contact.import_too_large",
    );
  });

  it("stops at the row cap and the column cap", () => {
    const rows = `phone\n${"+966500000000\n".repeat(MAX_IMPORT_ROWS + 1)}`;
    expect(importError(() => parseCsv(rows))).toBe(
      "contact.import_too_many_rows",
    );
    expect(parseCsv(`phone\n${"+966500000000\n".repeat(10)}`)).toHaveLength(11);
    const wide = Array.from({ length: MAX_IMPORT_COLUMNS + 1 }, (_, i) => i);
    expect(importError(() => parseCsv(wide.join(",")))).toBe(
      "contact.import_too_many_columns",
    );
  });

  it("refuses an unclosed quote", () => {
    expect(importError(() => parseCsv('name\n"open'))).toBe(
      "contact.import_unclosed_quote",
    );
  });
});

describe("import plan", () => {
  it("needs a phone or email column", () => {
    expect(importError(() => planContactImport([["name"]], FIELDS))).toBe(
      "contact.import_missing_identity_column",
    );
    expect(
      importError(() => planContactImport([["phone", "PHONE"]], FIELDS)),
    ).toBe("contact.import_duplicate_column");
  });

  it("normalises valid rows and reports each bad one by row and column", () => {
    const plan = planContactImport(
      [
        ["Name", "Phone", "Email", "City", "Tier", "Notes"],
        ["Sara", "+966 50 000 0001", "SARA@example.com", "Jeddah", "gold", "x"],
        ["Bad phone", "0500000002", "", "", "", ""],
        ["Bad tier", "+966500000003", "", "", "bronze", ""],
        ["No identity", "", "", "Riyadh", "", ""],
        ["Repeat", "", "sara@EXAMPLE.com", "", "", ""],
      ],
      FIELDS,
    );

    expect(plan.rows).toEqual([
      {
        row: 2,
        id: null,
        name: "Sara",
        email: "sara@example.com",
        phone: "+966500000001",
        customFields: { city: "Jeddah", tier: "gold" },
      },
    ]);
    expect(plan.errors).toEqual([
      { row: 3, code: "contact.invalid_phone", column: "phone" },
      { row: 4, code: "contact.field_invalid_option", column: "tier" },
      { row: 5, code: "contact.import_missing_identity" },
      { row: 6, code: "contact.import_duplicate_in_file" },
    ]);
    expect(plan.ignoredColumns).toEqual(["notes"]);
  });
});

describe("import headers", () => {
  it("reads Arabic column names and custom fields by label", () => {
    const plan = planContactImport(
      [
        ["الاسم", "رقم الجوال", "البريد الإلكتروني", "المدينة"],
        ["سارة", "+966500000001", "sara@example.com", "جدة"],
      ],
      [{ key: "city", label: "المدينة", type: "text", options: [] }],
    );
    expect(plan.errors).toEqual([]);
    expect(plan.ignoredColumns).toEqual([]);
    expect(plan.rows[0]).toMatchObject({
      name: "سارة",
      phone: "+966500000001",
      email: "sara@example.com",
      customFields: { city: "جدة" },
    });
  });
});

describe("import by exported id", () => {
  it("matches a row by its id alone, once per file", () => {
    const plan = planContactImport(
      [
        ["id", "name", "phone", "email"],
        ["c1", "Omar", "", ""],
        ["c1", "Again", "", ""],
        ["", "Nobody", "", ""],
      ],
      [],
    );
    expect(plan.rows).toEqual([
      {
        row: 2,
        id: "c1",
        name: "Omar",
        email: null,
        phone: null,
        customFields: {},
      },
    ]);
    expect(plan.errors).toEqual([
      { row: 3, code: "contact.import_duplicate_in_file" },
      { row: 4, code: "contact.import_missing_identity" },
    ]);
  });
});

describe("contact CSV export", () => {
  it("guards formula cells and re-imports unchanged", () => {
    const csv = toContactsCsv(
      ["tier"],
      [
        {
          id: "c1",
          name: "=HYPERLINK(1)",
          email: "sara@example.com",
          emailTrusted: true,
          phone: "+966500000001",
          channel: "whatsapp",
          whatsappStatus: "opted_out",
          createdAt: new Date("2026-12-01T00:00:00Z"),
          customFields: { tier: "gold" },
        },
      ],
    );

    expect(csv.startsWith("﻿id,name,email,unverified_email,phone,channel")).toBe(
      true,
    );
    expect(csv).toContain("'=HYPERLINK(1)");
    expect(csv).toContain(",'+966500000001,");

    const plan = planContactImport(parseCsv(csv), [
      { key: "tier", type: "select", options: ["gold"] },
    ]);
    expect(plan.errors).toEqual([]);
    expect(plan.rows[0]).toMatchObject({
      id: "c1",
      phone: "+966500000001",
      email: "sara@example.com",
      customFields: { tier: "gold" },
    });
    expect(plan.ignoredColumns).toEqual([
      "unverified_email",
      "channel",
      "whatsapp_status",
      "created_at",
    ]);
  });

  it("reserves every built-in column as a custom field key", () => {
    for (const column of CONTACT_CSV_HEADER) {
      expect(RESERVED_FIELD_KEYS.has(column)).toBe(true);
    }
  });

  it("keeps a self-reported email out of the column an import trusts", () => {
    const csv = toContactsCsv(
      [],
      [
        {
          id: "c2",
          name: "Visitor",
          email: "ceo@victim.example",
          emailTrusted: false,
          phone: "+966500000002",
          channel: "whatsapp",
          whatsappStatus: "unknown",
          createdAt: new Date("2026-12-01T00:00:00Z"),
          customFields: {},
        },
      ],
    );
    expect(csv).toContain("c2,Visitor,,ceo@victim.example,'+966500000002,");

    const plan = planContactImport(parseCsv(csv), []);
    expect(plan.errors).toEqual([]);
    expect(plan.rows[0]).toMatchObject({
      id: "c2",
      email: null,
      phone: "+966500000002",
    });
  });
});
