import { describe, expect, it } from "vitest";

import {
  cleanFilter,
  contactErrorKey,
  contactLabel,
  EMPTY_CONDITION,
  importErrorKey,
  isEmptyFilter,
  isSameFilter,
  suggestKey,
  toConditionRow,
  toConditions,
} from "./state";

import type { ContactFilter } from "./state";

const FULL: ContactFilter = {
  q: "سارة",
  channel: "telegram",
  labelIds: ["l1", "l2", "l3"],
  fields: [
    { key: "tier", op: "eq", value: "gold" },
    { key: "city", op: "contains", value: "Riy" },
    { key: "email", op: "set" },
    { key: "a_field_deleted_since", op: "unset" },
  ],
  whatsappOptedOut: false,
};

describe("contact filters", () => {
  it("drops empty parts and keeps a false choice", () => {
    expect(isEmptyFilter({})).toBe(true);
    expect(isEmptyFilter({ q: "  ", labelIds: [], fields: [] })).toBe(true);
    expect(cleanFilter({ q: " سارة ", whatsappOptedOut: false })).toEqual({
      q: "سارة",
      whatsappOptedOut: false,
    });
    expect(isEmptyFilter({ whatsappOptedOut: false })).toBe(false);
  });

  it("finds a number typed the way the list shows it", () => {
    expect(cleanFilter({ q: " +966 50 000 0014 " }).q).toBe("+966500000014");
    expect(cleanFilter({ q: "050-123" }).q).toBe("050123");
    expect(cleanFilter({ q: "Sara 12-14" }).q).toBe("Sara 12-14");
    expect(
      toConditions([
        { key: "phone", op: "contains", value: "50 000" },
        { key: "order", op: "eq", value: "50 000" },
      ]),
    ).toEqual([
      { key: "phone", op: "contains", value: "50000" },
      { key: "order", op: "eq", value: "50 000" },
    ]);
  });

  it("filters by finished conditions only", () => {
    expect(
      toConditions([
        EMPTY_CONDITION,
        { key: "tier", op: "eq", value: "  " },
        { key: "tier", op: "eq", value: " gold " },
        { key: "email", op: "unset", value: "left over" },
      ]),
    ).toEqual([
      { key: "tier", op: "eq", value: "gold" },
      { key: "email", op: "unset" },
    ]);
  });

  it("keeps every label and condition of a saved segment unchanged", () => {
    const fields = toConditions((FULL.fields ?? []).map(toConditionRow));
    expect(cleanFilter({ ...FULL, fields })).toEqual(FULL);
    expect(isSameFilter({ ...FULL, fields }, FULL)).toBe(true);
  });

  it("sees a changed rule, not a changed order", () => {
    expect(
      isSameFilter(FULL, {
        ...FULL,
        labelIds: ["l3", "l1", "l2"],
        fields: FULL.fields?.toReversed(),
      }),
    ).toBe(true);
    expect(isSameFilter(FULL, { ...FULL, labelIds: ["l1", "l2"] })).toBe(false);
    expect(
      isSameFilter(FULL, { ...FULL, fields: FULL.fields?.slice(0, 3) }),
    ).toBe(false);
    expect(isSameFilter({}, { whatsappOptedOut: false })).toBe(false);
  });
});

describe("field keys", () => {
  it("suggests a key the server accepts, from a Latin name only", () => {
    expect(suggestKey("Loyalty tier (2026)", [])).toBe("loyalty_tier_2026");
    expect(suggestKey("2nd phone", [])).toBe("nd_phone");
    expect(suggestKey("المدينة", [])).toBe("");
    expect(suggestKey("City", ["city"])).toBe("");
    expect(suggestKey("x".repeat(60), [])).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
  });
});

describe("labels and errors", () => {
  it("names a contact by name, then phone, then email", () => {
    expect(
      contactLabel({ name: null, phone: "+9665", email: "a@b.c" }, "Guest"),
    ).toBe("+9665");
    expect(
      contactLabel({ name: null, phone: null, email: null }, "Guest"),
    ).toBe("Guest");
  });

  it("maps API codes to translation keys", () => {
    expect(importErrorKey("contact.invalid_phone")).toBe("invalidPhone");
    expect(importErrorKey("something.else")).toBe("generic");
    expect(importErrorKey(undefined)).toBe("generic");
    expect(contactErrorKey("contact.phone_taken")).toBe("phoneTaken");
    expect(contactErrorKey("contact.phone_in_use")).toBe("phoneInUse");
    expect(contactErrorKey("contact.email_in_use")).toBe("emailInUse");
    expect(contactErrorKey("error.forbidden")).toBeUndefined();
    expect(contactErrorKey("constructor")).toBeUndefined();
    expect(importErrorKey("toString")).toBe("generic");
  });
});
