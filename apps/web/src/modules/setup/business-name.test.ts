import { describe, expect, it } from "vitest";

import { slugify } from "@workspace/shared/utils";

import { normalizeWebsiteUrl } from "../agents/lib/create-flow";
import { isBusinessName, nameFromHost } from "./business-name";

const guess = (typed: string) => {
  const site = normalizeWebsiteUrl(typed);
  if (!site.ok) throw new Error(`${typed} was refused`);
  return nameFromHost(site.url);
};

describe("nameFromHost", () => {
  it.each([
    ["rosecorner.sa", "Rosecorner"],
    ["www.rose-corner.com", "Rose Corner"],
    ["https://rosecorner.com.sa/ar/about", "Rosecorner"],
    ["shop.rosecorner.sa", "Rosecorner"],
    ["rosecorner.co.uk", "Rosecorner"],
    ["co.sa", "Co"],
    ["24clinic.sa", "24clinic"],
  ])("reads %j as %j", (typed, name) => {
    expect(guess(typed)).toBe(name);
  });

  it.each([
    // Shared store and profile hosts name the platform, not the business.
    "salla.sa/rosecorner",
    "rosecorner.myshopify.com",
    "rosecorner.zid.store",
    "instagram.com/rosecorner",
    // An Arabic domain is stored as xn--...
    "متجر-الورد.السعودية",
    // One letter is not a name the API takes.
    "x.sa",
  ])("does not guess from %j", (typed) => {
    expect(guess(typed)).toBe("");
  });

  it("never guesses a name that is too long to use", () => {
    const name = guess(`${"very-long-business-".repeat(3)}name.sa`);
    expect(name.length).toBeLessThanOrEqual(32);
    expect(isBusinessName(name)).toBe(true);
  });

  it("has nothing to say without a website", () => {
    expect(nameFromHost(null)).toBe("");
  });
});

describe("isBusinessName", () => {
  it("takes 2 to 32 characters, spaces around them aside", () => {
    expect(isBusinessName(" و ")).toBe(false);
    expect(isBusinessName("ورد")).toBe(true);
    expect(isBusinessName("a".repeat(32))).toBe(true);
    expect(isBusinessName("a".repeat(33))).toBe(false);
  });

  // The workspace address is made from the name (`generateSlug`).
  it("gives an Arabic name a usable address", () => {
    expect(slugify("متجر الريف", { lower: true })).toMatch(/^[a-z0-9-]{2,}$/);
  });
});
