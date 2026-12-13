import { describe, expect, it } from "vitest";

import {
  contactErrorKey,
  contactLabel,
  draftOf,
  EMPTY_DRAFT,
  importErrorKey,
  isEmptyFilter,
  toContactFilter,
} from "./state";

describe("contact filters", () => {
  it("drops empty toolbar parts", () => {
    expect(toContactFilter(EMPTY_DRAFT)).toEqual({});
    expect(isEmptyFilter(toContactFilter(EMPTY_DRAFT))).toBe(true);
    expect(
      toContactFilter({ ...EMPTY_DRAFT, search: "  ", fieldKey: "tier" }),
    ).toEqual({});
  });

  it("builds the API filter from every part", () => {
    expect(
      toContactFilter({
        search: " سارة ",
        channel: "whatsapp",
        labelId: "l1",
        fieldKey: "tier",
        fieldOp: "eq",
        fieldValue: " gold ",
        optedOut: false,
      }),
    ).toEqual({
      q: "سارة",
      channel: "whatsapp",
      labelIds: ["l1"],
      fields: [{ key: "tier", op: "eq", value: "gold" }],
      whatsappOptedOut: false,
    });
    expect(
      toContactFilter({ ...EMPTY_DRAFT, fieldKey: "email", fieldOp: "unset" }),
    ).toEqual({ fields: [{ key: "email", op: "unset" }] });
  });

  it("round-trips a saved segment through the toolbar", () => {
    const filter = {
      channel: "email" as const,
      labelIds: ["l1"],
      fields: [{ key: "tier", op: "contains" as const, value: "go" }],
    };
    expect(toContactFilter(draftOf(filter))).toEqual(filter);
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
