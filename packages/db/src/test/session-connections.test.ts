import { afterEach, describe, expect, it, vi } from "vitest";

const TRANSACTION_POOLER =
  "postgresql://postgres.ref:pw@aws-1-eu-west-1.pooler.supabase.com:6543/postgres";
const SESSION_POOLER =
  "postgresql://postgres.ref:pw@aws-1-eu-west-1.pooler.supabase.com:5432/postgres";

// The first load of the modules is slow on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

/** Fresh modules reading these URLs; none of them connects. */
const load = async (url: string, unpooled: string) => {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", url);
  vi.stubEnv("DATABASE_URL_UNPOOLED", unpooled);
  const server = await import("../server");
  const { rateLimitDb } = await import("../rate-limit");
  return { ...server, rateLimitDb };
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/**
 * Supabase's session pooler takes 15 clients in all (#1045). The web app runs
 * as many instances, so its small pools must not sit there.
 */
describe("session pooler connections (#1045)", () => {
  it("keeps the rate limiter off the session pooler", async () => {
    const { rateLimitDb } = await load(TRANSACTION_POOLER, SESSION_POOLER);
    expect(rateLimitDb.$client.options.port).toEqual([6543]);
  });

  it("keeps every timed pool off the session pooler", async () => {
    const { createTimedDatabase } = await load(
      TRANSACTION_POOLER,
      SESSION_POOLER,
    );
    const timed = createTimedDatabase({ statementMs: 2000 }, { max: 5 });
    expect(timed.$client.options.port).toEqual([6543]);
    expect(timed.$client.options.connection).not.toHaveProperty(
      "statement_timeout",
    );
  });

  it("sends the timeouts at connect time without a transaction pooler", async () => {
    const { createTimedDatabase } = await load(SESSION_POOLER, "");
    const timed = createTimedDatabase({ statementMs: 2000, lockMs: 1000 });
    expect(timed.$client.options.connection).toMatchObject({
      statement_timeout: 2000,
      lock_timeout: 1000,
    });
  });
});
