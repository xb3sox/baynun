import { afterAll, afterEach, describe, expect, it } from "vitest";

import { and, eq, like } from "@workspace/db";
import { consumeRateLimitBuckets, rateLimitDb } from "@workspace/db/rate-limit";
import { rateLimitBucket } from "@workspace/db/schema";
import { createDatabase, db } from "@workspace/db/server";
import { HttpException } from "@workspace/shared/utils";

import { appRouter } from "../index";
import {
  WIDGET_BODY_LIMIT_BYTES,
  DEFAULT_BODY_LIMIT_BYTES,
} from "../modules/abuse/body-limit";
import {
  checkAndConsumeRateLimits,
  createPostgresRateLimitStore,
  setRateLimitStoreForTest,
} from "../modules/abuse/rate-limiter";

import type { RateLimitBucketSpec } from "../modules/abuse/rate-limiter";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const KEY_PREFIX = `test:${RUN_ID}:`;
const WINDOW_MS = 60_000;
const ORIGIN = "http://localhost:3000";

// Windows that start in the future: rows stay unexpired (safe from the
// shared table's opportunistic cleanup) and no boundary falls mid-test.
const futureWindowStart = (offset = 1) =>
  (Math.floor(Date.now() / WINDOW_MS) + offset) * WINDOW_MS;

const bucket = (
  name: string,
  limit: number,
  scope: RateLimitBucketSpec["scope"] = "ip",
): RateLimitBucketSpec => ({
  scope,
  key: `${KEY_PREFIX}${name}`,
  limit,
  windowMs: WINDOW_MS,
});

const deferred = () => {
  let resolve: (() => void) | undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve: () => resolve?.() };
};

const secondDb = createDatabase();

afterEach(() => {
  setRateLimitStoreForTest(null);
});

afterAll(async () => {
  await db
    .delete(rateLimitBucket)
    .where(like(rateLimitBucket.key, `${KEY_PREFIX}%`));
  await secondDb.$client.end();
});

describe("Postgres rate-limit store", () => {
  it("enforces one combined limit across two instances with separate pools", async () => {
    const instanceA = createPostgresRateLimitStore(db);
    const instanceB = createPostgresRateLimitStore(secondDb);
    const spec = bucket("multi-instance", 4);
    const nowMs = futureWindowStart();

    const results = [];
    for (let i = 0; i < 6; i += 1) {
      const store = i % 2 === 0 ? instanceA : instanceB;
      results.push(await store.consume([spec], nowMs + i));
    }

    expect(results.map((r) => r.allowed)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(results[3]?.headers["X-RateLimit-Remaining"]).toBe("0");
    const denied = results[4];
    expect(denied?.exceeded?.scope).toBe("ip");
    expect(denied?.headers["Retry-After"]).toBe("60");
    expect(denied?.headers["X-RateLimit-Limit"]).toBe("4");
  });

  it("starts a fresh count when the window expires", async () => {
    const store = createPostgresRateLimitStore();
    const spec = bucket("expiry", 2);
    const nowMs = futureWindowStart();

    expect((await store.consume([spec], nowMs)).allowed).toBe(true);
    expect((await store.consume([spec], nowMs + 1)).allowed).toBe(true);
    const blocked = await store.consume([spec], nowMs + WINDOW_MS - 1);
    expect(blocked.allowed).toBe(false);
    expect(blocked.exceeded?.retryAfterSeconds).toBe(1);

    const nextWindow = await store.consume([spec], nowMs + WINDOW_MS);
    expect(nextWindow.allowed).toBe(true);
    expect(nextWindow.headers["X-RateLimit-Remaining"]).toBe("1");
  });

  it("never exceeds the limit under parallel increments", async () => {
    const instanceA = createPostgresRateLimitStore(db);
    const instanceB = createPostgresRateLimitStore(secondDb);
    const spec = bucket("concurrency", 10);
    const nowMs = futureWindowStart();

    const outcomes = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        (i % 2 === 0 ? instanceA : instanceB).consume([spec], nowMs),
      ),
    );

    expect(outcomes.filter((o) => o.allowed)).toHaveLength(10);
    const [row] = await db
      .select({ count: rateLimitBucket.count })
      .from(rateLimitBucket)
      .where(
        and(
          eq(rateLimitBucket.key, spec.key),
          eq(rateLimitBucket.windowStartMs, nowMs),
        ),
      );
    expect(row?.count).toBe(10);
  });

  it("does not consume other buckets when one bucket denies the request", async () => {
    const store = createPostgresRateLimitStore();
    const ip = bucket("all-or-nothing:ip", 5);
    const workspace = bucket("all-or-nothing:ws", 1, "workspace");
    const nowMs = futureWindowStart();

    expect((await store.consume([ip, workspace], nowMs)).allowed).toBe(true);
    const denied = await store.consume([ip, workspace], nowMs + 1);
    expect(denied.allowed).toBe(false);
    expect(denied.exceeded?.scope).toBe("workspace");

    // The denied request was rolled back: the IP bucket holds one hit, not two.
    const ipOnly = await store.consume([ip], nowMs + 2);
    expect(ipOnly.headers["X-RateLimit-Remaining"]).toBe("3");
  });
});

describe("limiter pool deadline", () => {
  // Behind a transaction pooler the pool sends no settings, so each
  // transaction sets its own (#1045); `db` alone would wait 10 seconds.
  it.each([
    { via: "pool", database: rateLimitDb, options: {} },
    { via: "transaction", database: db, options: { setTimeouts: true } },
  ])(
    "cancels a write stuck behind a row lock ($via settings)",
    async ({ via, database, options }) => {
      const spec = bucket(`locked-${via}`, 5);
      const nowMs = futureWindowStart();
      await consumeRateLimitBuckets(db, [spec], nowMs);

      const held = deferred();
      const locked = deferred();
      const lock = secondDb.transaction(async (tx) => {
        await tx
          .select()
          .from(rateLimitBucket)
          .where(eq(rateLimitBucket.key, spec.key))
          .for("update");
        locked.resolve();
        await held.promise;
      });
      await locked.promise;

      try {
        const startedAt = Date.now();
        const error: unknown = await consumeRateLimitBuckets(
          database,
          [spec],
          nowMs + 1,
          options,
        ).catch((e: unknown) => e);
        // Postgres cancelled the statement (drizzle wraps the driver error).
        expect(String((error as Error).cause)).toMatch(
          /canceling statement due to (lock|statement) timeout/,
        );
        expect(Date.now() - startedAt).toBeLessThan(3000);
      } finally {
        held.resolve();
        await lock;
      }

      // The cancelled write did not land: still one hit, four left.
      const after = await consumeRateLimitBuckets(db, [spec], nowMs + 2);
      expect(after[0]?.count).toBe(2);
    },
  );

  it("counts and denies the same with transaction settings", async () => {
    const specs = [bucket("tx-a", 1), bucket("tx-b", 5, "workspace")];
    const nowMs = futureWindowStart();
    const consume = (buckets: RateLimitBucketSpec[]) =>
      consumeRateLimitBuckets(db, buckets, nowMs, { setTimeouts: true });

    expect((await consume(specs)).map((s) => s.allowed)).toEqual([true, true]);
    const denied = await consume(specs);
    expect(denied.find((s) => s.scope === "ip")?.allowed).toBe(false);
    // The denied request consumed nothing.
    const [left] = await consume(specs.slice(1));
    expect(left?.count).toBe(2);
  });
});

describe("expired bucket cleanup", () => {
  it.each([false, true])(
    "prunes expired rows on write (transaction settings: %s)",
    async (setTimeouts) => {
      const expiredKey = `${KEY_PREFIX}expired`;
      await db.insert(rateLimitBucket).values({
        scope: "ip",
        key: expiredKey,
        windowStartMs: 0,
        count: 1,
        maxCount: 1,
        expiresAt: new Date(Date.now() - 10 * 60_000),
      });

      await consumeRateLimitBuckets(
        db,
        [bucket("cleanup-trigger", 5)],
        futureWindowStart(),
        {
          cleanupProbability: 1,
          setTimeouts,
        },
      );

      let remaining = 1;
      for (let i = 0; i < 20 && remaining > 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        remaining = (
          await db
            .select({ key: rateLimitBucket.key })
            .from(rateLimitBucket)
            .where(eq(rateLimitBucket.key, expiredKey))
        ).length;
      }
      expect(remaining).toBe(0);
    },
  );
});

describe("limiter store failure modes", () => {
  const failingStore = {
    consume: () => Promise.reject(new Error("store down")),
  };

  it("fails closed with 503 by default", async () => {
    setRateLimitStoreForTest(failingStore);
    const error: unknown = await checkAndConsumeRateLimits([
      bucket("fail-closed", 5),
    ]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).status).toBe(503);
    expect((error as HttpException).code).toBe("rate_limit.unavailable");
    expect((error as HttpException).headers?.["Retry-After"]).toBe("5");
  });

  it("fails open only when the limiter opts in", async () => {
    setRateLimitStoreForTest(failingStore);
    const outcome = await checkAndConsumeRateLimits(
      [bucket("fail-open", 5)],
      Date.now(),
      "open",
    );
    expect(outcome.allowed).toBe(true);
  });

  it("treats a stalled store as unavailable instead of queueing requests", async () => {
    setRateLimitStoreForTest({ consume: () => new Promise(() => undefined) });
    const startedAt = Date.now();

    const open = await checkAndConsumeRateLimits(
      [bucket("stalled-open", 5)],
      Date.now(),
      "open",
    );
    expect(open.allowed).toBe(true);

    const closed: unknown = await checkAndConsumeRateLimits([
      bucket("stalled-closed", 5),
    ]).catch((e: unknown) => e);
    expect((closed as HttpException).status).toBe(503);
    expect(Date.now() - startedAt).toBeLessThan(4000);
  });
});

describe("request body cap", () => {
  const post = (path: string, body: BodyInit, headers = {}) =>
    appRouter.request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        ...headers,
      },
      body,
      // @ts-expect-error -- Node needs duplex for streamed request bodies
      duplex: "half",
    });

  it("returns 413 in the app error shape on public widget routes", async () => {
    const oversized = JSON.stringify({
      messages: [
        { role: "user", content: "x".repeat(WIDGET_BODY_LIMIT_BYTES) },
      ],
    });

    const declared = await post(
      `/api/widget/${RUN_ID}/chat/stream`,
      oversized,
      {
        "content-length": String(Buffer.byteLength(oversized)),
      },
    );
    expect(declared.status).toBe(413);
    expect(await declared.json()).toMatchObject({
      code: "request.body_too_large",
      status: 413,
    });

    const streamed = await post(
      `/api/widget/${RUN_ID}/chat/stream`,
      new Blob([oversized]).stream(),
    );
    expect(streamed.status).toBe(413);
  });

  it("keeps the larger cap for attachment uploads and the default elsewhere", async () => {
    const midSized = "x".repeat(WIDGET_BODY_LIMIT_BYTES + 1024);

    const upload = await post(
      `/api/widget/${RUN_ID}/conversations/${RUN_ID}/attachments`,
      midSized,
    );
    expect(upload.status).not.toBe(413);

    const tooLargeForApi = await post(
      "/api/ai/chat",
      "x".repeat(DEFAULT_BODY_LIMIT_BYTES + 1),
    );
    expect(tooLargeForApi.status).toBe(413);

    // Inbound email posts carry attachments inline: past the default cap.
    const inboundEmail = await post(
      `/api/channels/email/inbound/unknown-token-${RUN_ID}`,
      "x".repeat(DEFAULT_BODY_LIMIT_BYTES + 1),
    );
    expect(inboundEmail.status).toBe(404);
  });
});
