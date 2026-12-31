import { describe, expect, it } from "vitest";

import { RecordsApiError } from "~/modules/common/records/errors";

import { draftOf, fieldOfError, invalidNumber, patchOf } from "./draft";

const start = draftOf({
  name: "Sara",
  phone: "+966500000001",
  email: null,
  customFields: { city: "Riyadh", visits: "3" },
});

describe("patchOf", () => {
  it("sends nothing when nothing changed, spaces aside", () => {
    expect(patchOf(start, start)).toEqual({});
    expect(patchOf({ ...start, name: " Sara " }, start)).toEqual({});
  });

  it("sends only what changed, and null for an emptied field", () => {
    expect(
      patchOf(
        {
          ...start,
          phone: "",
          email: " sara@example.com ",
          fields: { ...start.fields, city: "" },
        },
        start,
      ),
    ).toEqual({
      phone: null,
      email: "sara@example.com",
      customFields: { city: null },
    });
  });

  it("sends a custom field that had no value before", () => {
    expect(
      patchOf({ ...start, fields: { ...start.fields, tier: "Gold" } }, start),
    ).toEqual({ customFields: { tier: "Gold" } });
  });
});

describe("invalidNumber", () => {
  const fields = [
    { key: "city", type: "text" as const },
    { key: "visits", type: "number" as const },
  ];

  it("finds a changed number field that holds words", () => {
    expect(invalidNumber({ customFields: { visits: "three" } }, fields)).toBe(
      "custom:visits",
    );
  });

  it("lets numbers, emptied fields and other types through", () => {
    const fine: Record<string, string | null>[] = [
      { visits: "4.5" },
      { visits: null },
      { city: "three" },
    ];
    for (const customFields of fine) {
      expect(invalidNumber({ customFields }, fields)).toBeUndefined();
    }
    expect(invalidNumber({}, fields)).toBeUndefined();
  });
});

describe("fieldOfError", () => {
  it.each([
    ["contact.phone_taken", "phone"],
    ["contact.phone_in_use", "phone"],
    ["contact.invalid_phone", "phone"],
    ["contact.email_taken", "email"],
    ["contact.email_in_use", "email"],
    ["contact.invalid_email", "email"],
  ])("puts %s under the %s", (code, field) => {
    expect(fieldOfError(new RecordsApiError(409, code, "refused"))).toBe(field);
  });

  it("puts a refused custom value under its own field", () => {
    expect(
      fieldOfError(
        new RecordsApiError(
          422,
          "contact.field_invalid_option",
          "Invalid value: loyalty_tier",
        ),
      ),
    ).toBe("custom:loyalty_tier");
  });

  it("names no field for anything else", () => {
    expect(
      fieldOfError(new RecordsApiError(403, undefined, "Forbidden")),
    ).toBeUndefined();
    expect(fieldOfError(new Error("offline"))).toBeUndefined();
  });
});
