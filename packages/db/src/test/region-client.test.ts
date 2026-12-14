import { describe, expect, it } from "vitest";

import { db, getDatabase } from "../server";

describe("getDatabase (#659)", () => {
  it("returns the shared client for ksa", () => {
    expect(getDatabase("ksa")).toBe(db);
  });

  it("fails clearly for a region with no database", () => {
    expect(() => getDatabase("eu")).toThrow(/region "eu"/);
  });
});
