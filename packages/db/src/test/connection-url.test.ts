import { describe, expect, it } from "vitest";

import { createDatabase } from "../server";
import { connectionOptions, isTransactionPooler, unpooledUrl } from "../url";

const SUPABASE_POOLER =
  "postgresql://postgres.ref:pw@aws-0-eu-central-1.pooler.supabase.com:6543/postgres";
const SUPABASE_SESSION =
  "postgresql://postgres.ref:pw@aws-0-eu-central-1.pooler.supabase.com:5432/postgres";
const LOCAL = "postgresql://baynun:baynun_local_dev@localhost:54329/baynun";

/** Issue #135: Supabase transaction pooler (Supavisor, port 6543). */
describe("isTransactionPooler", () => {
  it("detects the Supavisor transaction port", () => {
    expect(isTransactionPooler(SUPABASE_POOLER)).toBe(true);
  });

  it("detects an explicit pgbouncer=true flag", () => {
    expect(isTransactionPooler(`${LOCAL}?pgbouncer=true`)).toBe(true);
  });

  it("treats session and direct URLs as unpooled", () => {
    expect(isTransactionPooler(SUPABASE_SESSION)).toBe(false);
    expect(isTransactionPooler(LOCAL)).toBe(false);
  });
});

describe("connectionOptions", () => {
  it("disables prepared statements and startup settings on the pooler", () => {
    expect(connectionOptions(SUPABASE_POOLER)).toEqual({
      prepare: false,
      sendStartupSettings: false,
    });
  });

  it("keeps prepared statements and startup settings on a direct URL", () => {
    expect(connectionOptions(LOCAL)).toEqual({
      prepare: true,
      sendStartupSettings: true,
    });
  });
});

describe("unpooledUrl", () => {
  it("prefers DATABASE_URL_UNPOOLED", () => {
    expect(
      unpooledUrl({
        DATABASE_URL: SUPABASE_POOLER,
        DATABASE_URL_UNPOOLED: SUPABASE_SESSION,
      }),
    ).toBe(SUPABASE_SESSION);
  });

  it("falls back to DATABASE_URL when unset or blank", () => {
    expect(unpooledUrl({ DATABASE_URL: LOCAL })).toBe(LOCAL);
    expect(
      unpooledUrl({ DATABASE_URL: LOCAL, DATABASE_URL_UNPOOLED: "" }),
    ).toBe(LOCAL);
  });
});

describe("createDatabase on the transaction pooler (#135)", () => {
  it("refuses startup settings the pooler would not keep", () => {
    expect(() =>
      createDatabase(SUPABASE_POOLER, {
        connection: { statement_timeout: 1000 },
      }),
    ).toThrow(/session URL/);
  });
});
