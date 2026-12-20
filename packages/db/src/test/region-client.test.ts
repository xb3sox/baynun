import { describe, expect, it } from "vitest";

import { getDatabaseUrl } from "../region";
import { db, getDatabase } from "../server";

describe("getDatabase (#659)", () => {
  it("returns the shared client for ksa", () => {
    expect(getDatabase("ksa")).toBe(db);
  });

  it("fails clearly for a region with no database", () => {
    expect(() => getDatabase("eu")).toThrow(/region "eu"/);
  });
});

describe("getDatabaseUrl region mapping (#135)", () => {
  const frankfurt =
    "postgresql://postgres.ref:pw@aws-0-eu-central-1.pooler.supabase.com:6543/postgres";

  it("maps regions by variable, never by the host name", () => {
    expect(getDatabaseUrl("eu", { DATABASE_URL_EU: frankfurt })).toBe(
      frankfurt,
    );
    expect(() => getDatabaseUrl("ksa", { DATABASE_URL_EU: frankfurt })).toThrow(
      /region "ksa"/,
    );
  });
});
