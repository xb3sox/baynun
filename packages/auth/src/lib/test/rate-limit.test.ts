import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth/minimal";
import { afterAll, describe, expect, it } from "vitest";

import { and, eq, inArray } from "@workspace/db";
import * as schema from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { env } from "../../env";
import {
  authRateLimit,
  authRateLimitStorage,
  CLIENT_IP_HEADER,
  normalizeAuthRateLimitKey,
  scaleRules,
} from "../rate-limit";

const BASE_URL = "http://localhost:3000";
const SIGN_IN_PATH = "/sign-in/email" as const;
const INVITE_PATH = "/organization/invite-member";

// A random private IP per run keeps this run's buckets apart in the shared DB.
const CLIENT_IP = `10.${Math.floor(Math.random() * 256)}.${Math.floor(
  Math.random() * 256,
)}.${1 + Math.floor(Math.random() * 254)}`;

// Two independent Better Auth instances, as two app replicas would be.
const createInstance = () =>
  betterAuth({
    baseURL: BASE_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, { provider: "pg", schema }),
    emailAndPassword: { enabled: true },
    rateLimit: { ...authRateLimit, enabled: true },
    advanced: { ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } },
  });

const signIn = (instance: ReturnType<typeof createInstance>) =>
  instance.handler(
    new Request(`${BASE_URL}/api/auth${SIGN_IN_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: BASE_URL,
        [CLIENT_IP_HEADER]: CLIENT_IP,
      },
      body: JSON.stringify({
        email: `rate-limit-${crypto.randomUUID()}@example.com`,
        password: "WrongPassword123!",
      }),
    }),
  );

// Fixed windows: start well inside one so the counter cannot reset mid-test.
const waitForFreshWindow = async (windowMs: number) => {
  const msLeft = windowMs - (Date.now() % windowMs);
  if (msLeft < 20_000) {
    await new Promise((resolve) => setTimeout(resolve, msLeft + 50));
  }
};

const deferred = () => {
  let resolve: (() => void) | undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve: () => resolve?.() };
};

const LOCKED_KEY = `${CLIENT_IP}|/locked-store-test`;
const bucketWhere = and(
  eq(schema.rateLimitBucket.scope, "auth"),
  inArray(schema.rateLimitBucket.key, [
    `${CLIENT_IP}|${SIGN_IN_PATH}`,
    LOCKED_KEY,
    `${CLIENT_IP}|${INVITE_PATH}`,
  ]),
);

afterAll(async () => {
  await db.delete(schema.rateLimitBucket).where(bucketWhere);
});

describe("Better Auth rate limiting on Postgres", () => {
  it("returns 429 on sign-in after the shared limit across instances", async () => {
    const instances = [createInstance(), createInstance()];
    const { max: limit, window } = authRateLimit.customRules[SIGN_IN_PATH];

    await waitForFreshWindow(window * 1000);

    const statuses: number[] = [];
    for (let i = 0; i <= limit; i += 1) {
      const instance = instances[i % 2];
      if (!instance) throw new Error("missing instance");
      statuses.push((await signIn(instance)).status);
    }

    // Wrong credentials until the limit, then the shared limit trips.
    expect(statuses.slice(0, limit)).toEqual(Array(limit).fill(401));
    expect(statuses[limit]).toBe(429);

    const [row] = await db
      .select({ count: schema.rateLimitBucket.count })
      .from(schema.rateLimitBucket)
      .where(
        and(
          eq(schema.rateLimitBucket.scope, "auth"),
          eq(schema.rateLimitBucket.key, `${CLIENT_IP}|${SIGN_IN_PATH}`),
        ),
      );
    expect(row?.count).toBe(limit);
  }, 40_000);
});

describe("auth rate-limit storage failure", () => {
  it("fails closed when the store stalls", async () => {
    const rule = { window: 60, max: 5 };
    await waitForFreshWindow(rule.window * 1000);
    expect((await authRateLimitStorage.consume(LOCKED_KEY, rule)).allowed).toBe(
      true,
    );

    const held = deferred();
    const locked = deferred();
    const lock = db.transaction(async (tx) => {
      await tx
        .select()
        .from(schema.rateLimitBucket)
        .where(eq(schema.rateLimitBucket.key, LOCKED_KEY))
        .for("update");
      locked.resolve();
      await held.promise;
    });
    await locked.promise;

    try {
      expect(await authRateLimitStorage.consume(LOCKED_KEY, rule)).toEqual({
        allowed: false,
        retryAfter: 5,
      });
    } finally {
      held.resolve();
      await lock;
    }
  }, 40_000);
});

describe("normalizeAuthRateLimitKey", () => {
  it("keeps reset tokens out of stored keys", () => {
    expect(normalizeAuthRateLimitKey("10.0.0.1|/reset-password/abc123")).toBe(
      "10.0.0.1|/reset-password/:token",
    );
    expect(normalizeAuthRateLimitKey("10.0.0.1|/reset-password")).toBe(
      "10.0.0.1|/reset-password",
    );
  });
});

describe("scaleRules", () => {
  const rules = { "/sign-in/email": { window: 60, max: 5 } };
  const local = "http://localhost:3000";

  it("keeps production limits by default", () => {
    expect(authRateLimit.customRules["/sign-in/email"]).toEqual({
      window: 60,
      max: 5,
    });
    expect(scaleRules(rules, 1, local)).toBe(rules);
  });

  it("multiplies max but not the window for a local app", () => {
    expect(scaleRules(rules, 10, local)).toEqual({
      "/sign-in/email": { window: 60, max: 50 },
    });
  });

  it("ignores the multiplier for a non-local or missing app URL", () => {
    for (const url of [
      "https://app.example.com",
      "http://localhost.evil.com",
      "nope",
      undefined,
    ]) {
      expect(scaleRules(rules, 10, url)).toBe(rules);
    }
  });
});

describe("workspace invitation limit", () => {
  it("allows 30 invite requests in ten minutes from one address", async () => {
    await waitForFreshWindow(600_000);
    const instance = createInstance();
    const statuses: number[] = [];
    for (let index = 0; index < 31; index += 1) {
      const res = await instance.handler(
        new Request(`${BASE_URL}/api/auth${INVITE_PATH}`, {
          method: "POST",
          headers: { origin: BASE_URL, [CLIENT_IP_HEADER]: CLIENT_IP },
        }),
      );
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 30)).not.toContain(429);
    expect(statuses[30]).toBe(429);
  }, 60_000);
});
