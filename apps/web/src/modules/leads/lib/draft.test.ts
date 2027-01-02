import { describe, expect, it } from "vitest";

import { draftOf, hasDetails, mistakeIn, patchOf } from "./draft";

const start = draftOf({
  name: "Sara",
  phone: "+966500000001",
  email: null,
  company: "Noor Co",
  interest: null,
});
const nobody = { ...start, name: " ", phone: "", email: "" };

describe("patchOf", () => {
  it("sends nothing when nothing changed, spaces aside", () => {
    expect(patchOf(start, start)).toEqual({});
    expect(patchOf({ ...start, name: " Sara " }, start)).toEqual({});
  });

  it("sends only what changed, and null for an emptied field", () => {
    expect(
      patchOf({ ...start, email: " sara@example.com ", company: "  " }, start),
    ).toEqual({ email: "sara@example.com", company: null });
  });
});

describe("hasDetails", () => {
  it("tells the details from the status, the assignee and the notes", () => {
    expect(hasDetails({ interest: null })).toBe(true);
    expect(hasDetails({ name: "Sara", notes: "Call after 5" })).toBe(true);
    expect(hasDetails({ status: "contacted" })).toBe(false);
    expect(hasDetails({ assignedUserId: null })).toBe(false);
    expect(hasDetails({ notes: "Call after 5" })).toBe(false);
  });
});

describe("mistakeIn", () => {
  it("wants a name, a phone or an email", () => {
    expect(mistakeIn(nobody, start)).toBe("identity");
    expect(mistakeIn({ ...nobody, name: "Sara" }, start)).toBeUndefined();
    expect(mistakeIn({ ...nobody, phone: "0500" }, start)).toBeUndefined();
    expect(mistakeIn({ ...nobody, email: "s@noor.co" }, start)).toBeUndefined();
  });

  it("refuses a new email that is not one, and leaves an old one alone", () => {
    expect(mistakeIn({ ...start, email: "sara@" }, start)).toBe("email");
    const old = { ...start, email: "sara at noor" };
    expect(mistakeIn({ ...old, name: "Sara A" }, old)).toBeUndefined();
  });
});
