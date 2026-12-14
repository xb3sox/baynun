import { createMiddleware } from "hono/factory";
import { isIP } from "node:net";

import {
  consumeRateLimitBuckets,
  peekRateLimitBuckets,
  rateLimitDb,
  withRateLimitTimeout,
} from "@workspace/db/rate-limit";
import { HttpStatusCode, NodeEnv } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException, isLocalAppUrl } from "@workspace/shared/utils";

import { env } from "../../env";

import type { Context } from "hono";

export type RateLimitScope = "ip" | "session" | "workspace";
export type TrustedProxyProvider =
  | "none"
  | "cloudflare"
  | "vercel"
  | "forwarded"
  | "gcp-lb";

export interface RateLimitBucketSpec {
  scope: RateLimitScope;
  key: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitExceededInfo {
  scope: RateLimitScope;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
}

export interface RateLimitOutcome {
  allowed: boolean;
  exceeded?: RateLimitExceededInfo;
  headers: Record<string, string>;
}

/**
 * What a limiter does when its store is unreachable. Each call site picks one:
 * - "closed": refuse the request (503). Use for auth, public chat and anything
 *   that spends AI budget, where an unenforced limit is an abuse window.
 * - "open": let the request through and log a warning. Only for coarse,
 *   low-risk guards that sit in front of fail-closed limiters.
 */
export type RateLimitFailureMode = "closed" | "open";

export interface RateLimitStore {
  consume: (
    buckets: RateLimitBucketSpec[],
    nowMs: number,
  ) => Promise<RateLimitOutcome>;
  /** Same answer as `consume`, without recording a hit. */
  peek?: (
    buckets: RateLimitBucketSpec[],
    nowMs: number,
  ) => Promise<RateLimitOutcome>;
}

interface StoredBucket {
  timestamps: number[];
  windowMs: number;
}

const MAX_EPHEMERAL_KEYS = 10_000;
const MAX_WORKSPACE_KEYS = 50_000;

// Isolate workspace buckets from ephemeral IP/session floods and enforce true LRU eviction.
const ephemeralRateLimitStore = new Map<string, StoredBucket>();
const workspaceRateLimitStore = new Map<string, StoredBucket>();

function getStoreForScope(scope: RateLimitScope): {
  store: Map<string, StoredBucket>;
  maxKeys: number;
} {
  if (scope === "workspace") {
    return { store: workspaceRateLimitStore, maxKeys: MAX_WORKSPACE_KEYS };
  }
  return { store: ephemeralRateLimitStore, maxKeys: MAX_EPHEMERAL_KEYS };
}

function touchLruBucket(
  store: Map<string, StoredBucket>,
  key: string,
  bucket: StoredBucket,
): void {
  store.delete(key);
  store.set(key, bucket);
}

function pruneExpiredKeys(
  store: Map<string, StoredBucket>,
  maxKeys: number,
  nowMs: number,
): void {
  for (const [key, entry] of store.entries()) {
    const active = entry.timestamps.filter((ts) => ts > nowMs - entry.windowMs);
    if (active.length === 0) {
      store.delete(key);
    } else if (active.length !== entry.timestamps.length) {
      entry.timestamps = active;
    }
  }

  while (store.size > maxKeys) {
    const oldestKey = store.keys().next().value;
    if (typeof oldestKey !== "string") {
      break;
    }
    store.delete(oldestKey);
  }
}

let hasLoggedUnresolvedClientIp = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function validateSingleIp(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && isIP(trimmed) !== 0 ? trimmed : null;
}

function validForwardedHops(headerValue: string | null): string[] {
  if (!headerValue) {
    return [];
  }
  return headerValue
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && isIP(part) !== 0);
}

function extractRightmostValidIp(headerValue: string | null): string | null {
  const validHops = validForwardedHops(headerValue);
  return validHops[validHops.length - 1] ?? null;
}

/**
 * Google Cloud external Application Load Balancer: it appends
 * `<client IP>, <load balancer IP>` to X-Forwarded-For, so the client is the
 * second hop from the right (anything further left was sent by the client).
 * Fewer than two hops means the request did not come through the load
 * balancer, so no hop is trusted (the caller falls back to the socket). Only
 * safe when Cloud Run ingress is internal + load balancer: a request sent
 * straight to the service could otherwise choose this hop.
 */
function extractGcpLoadBalancerClientIp(
  headerValue: string | null,
): string | null {
  const validHops = validForwardedHops(headerValue);
  return validHops.length >= 2
    ? (validHops[validHops.length - 2] ?? null)
    : null;
}

function extractSocketRemoteAddress(c: Context): string | null {
  const rawEnv: unknown = c.env;
  if (!isRecord(rawEnv) || !("incoming" in rawEnv)) {
    return null;
  }
  const incoming = rawEnv.incoming;
  if (!isRecord(incoming) || !("socket" in incoming)) {
    return null;
  }
  const socket = incoming.socket;
  if (!isRecord(socket) || !("remoteAddress" in socket)) {
    return null;
  }
  return typeof socket.remoteAddress === "string"
    ? validateSingleIp(socket.remoteAddress)
    : null;
}

// Refuse to start in production until the operator states which proxy headers
// to trust ("none" = socket address only), so the IP limit is never guessed.
if (env.NODE_ENV === NodeEnv.PRODUCTION && !env.TRUSTED_PROXY_PROVIDER) {
  throw new Error(
    'TRUSTED_PROXY_PROVIDER must be set in production ("none", "cloudflare", "vercel", "forwarded" or "gcp-lb").',
  );
}

let trustedProxyProviderTestOverride: TrustedProxyProvider | null = null;

export function setTrustedProxyProviderForTest(
  provider: TrustedProxyProvider | null,
): void {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) {
    return;
  }
  trustedProxyProviderTestOverride = provider;
}

export function resolveTrustedProxyProvider(
  override?: TrustedProxyProvider,
): TrustedProxyProvider {
  if (override) {
    return override;
  }
  if (trustedProxyProviderTestOverride) {
    return trustedProxyProviderTestOverride;
  }
  if (env.TRUSTED_PROXY_PROVIDER) {
    return env.TRUSTED_PROXY_PROVIDER;
  }
  return env.NODE_ENV === NodeEnv.PRODUCTION ? "none" : "forwarded";
}

export function extractClientIp(
  headers: Headers,
  options?: {
    provider?: TrustedProxyProvider;
    remoteAddress?: string | null;
  },
): string | null {
  const provider = resolveTrustedProxyProvider(options?.provider);

  if (provider === "cloudflare") {
    const cfIp = validateSingleIp(headers.get("cf-connecting-ip"));
    if (cfIp) {
      return cfIp;
    }
  } else if (provider === "vercel") {
    const vercelIp = extractRightmostValidIp(
      headers.get("x-vercel-forwarded-for"),
    );
    if (vercelIp) {
      return vercelIp;
    }
    const realIp = validateSingleIp(headers.get("x-real-ip"));
    if (realIp) {
      return realIp;
    }
  } else if (provider === "gcp-lb") {
    const lbIp = extractGcpLoadBalancerClientIp(headers.get("x-forwarded-for"));
    if (lbIp) {
      return lbIp;
    }
  } else if (provider === "forwarded") {
    const forwardedIp = extractRightmostValidIp(headers.get("x-forwarded-for"));
    if (forwardedIp) {
      return forwardedIp;
    }
    const realIp = validateSingleIp(headers.get("x-real-ip"));
    if (realIp) {
      return realIp;
    }
  }

  return validateSingleIp(options?.remoteAddress);
}

export function extractClientIpFromContext(c: Context): string | null {
  return extractClientIp(c.req.raw.headers, {
    remoteAddress: extractSocketRemoteAddress(c),
  });
}

export function resetRateLimiterStore(): void {
  ephemeralRateLimitStore.clear();
  workspaceRateLimitStore.clear();
  hasLoggedUnresolvedClientIp = false;
}

export function getRateLimiterStoreSizesForTest(): {
  ephemeral: number;
  workspace: number;
} {
  return {
    ephemeral: ephemeralRateLimitStore.size,
    workspace: workspaceRateLimitStore.size,
  };
}

function consumeInMemory(
  buckets: RateLimitBucketSpec[],
  nowMs: number,
): RateLimitOutcome {
  if (ephemeralRateLimitStore.size > MAX_EPHEMERAL_KEYS) {
    pruneExpiredKeys(ephemeralRateLimitStore, MAX_EPHEMERAL_KEYS, nowMs);
  }
  if (workspaceRateLimitStore.size > MAX_WORKSPACE_KEYS) {
    pruneExpiredKeys(workspaceRateLimitStore, MAX_WORKSPACE_KEYS, nowMs);
  }

  const evaluated: Array<{
    spec: RateLimitBucketSpec;
    store: Map<string, StoredBucket>;
    maxKeys: number;
    activeTimestamps: number[];
  }> = [];

  for (const spec of buckets) {
    const { store, maxKeys } = getStoreForScope(spec.scope);
    const cutoff = nowMs - spec.windowMs;
    const existing = store.get(spec.key)?.timestamps ?? [];
    const activeTimestamps = existing.filter((ts) => ts > cutoff);
    evaluated.push({ spec, store, maxKeys, activeTimestamps });
  }

  // Phase 1: validate every bucket before recording the request in any bucket
  for (const item of evaluated) {
    if (item.activeTimestamps.length >= item.spec.limit) {
      touchLruBucket(item.store, item.spec.key, {
        timestamps: item.activeTimestamps,
        windowMs: item.spec.windowMs,
      });

      const oldestTs = item.activeTimestamps[0] ?? nowMs;
      const resetAtMs = oldestTs + item.spec.windowMs;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((resetAtMs - nowMs) / 1000),
      );
      const headers: Record<string, string> = {
        "Retry-After": String(retryAfterSeconds),
        "X-RateLimit-Scope": item.spec.scope,
        "X-RateLimit-Limit": String(item.spec.limit),
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(Math.ceil(resetAtMs / 1000)),
      };

      return {
        allowed: false,
        exceeded: {
          scope: item.spec.scope,
          limit: item.spec.limit,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds,
        },
        headers,
      };
    }
  }

  // Phase 2: commit hit across all buckets and return tightest remaining headers
  let tightestRemaining = Number.POSITIVE_INFINITY;
  let tightestLimit = 0;
  let tightestResetAtMs = nowMs + 60_000;

  for (const item of evaluated) {
    const nextTimestamps = [...item.activeTimestamps, nowMs];
    touchLruBucket(item.store, item.spec.key, {
      timestamps: nextTimestamps,
      windowMs: item.spec.windowMs,
    });

    if (item.store.size > item.maxKeys) {
      pruneExpiredKeys(item.store, item.maxKeys, nowMs);
    }

    const remaining = Math.max(0, item.spec.limit - nextTimestamps.length);
    const oldestTs = nextTimestamps[0] ?? nowMs;
    const resetAtMs = oldestTs + item.spec.windowMs;
    if (remaining < tightestRemaining) {
      tightestRemaining = remaining;
      tightestLimit = item.spec.limit;
      tightestResetAtMs = resetAtMs;
    }
  }

  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(tightestLimit),
    "X-RateLimit-Remaining": String(
      Number.isFinite(tightestRemaining) ? tightestRemaining : 0,
    ),
    "X-RateLimit-Reset": String(Math.ceil(tightestResetAtMs / 1000)),
  };

  return {
    allowed: true,
    headers,
  };
}

/**
 * Process-local sliding-window store. Unit tests only: it is never the
 * default and `setRateLimitStoreForTest` refuses to install it in production,
 * because per-instance counters do not hold across replicas or deploys.
 */
export const memoryRateLimitStore: RateLimitStore = {
  consume: (buckets, nowMs) => Promise.resolve(consumeInMemory(buckets, nowMs)),
  peek: (buckets, nowMs) => Promise.resolve(peekInMemory(buckets, nowMs)),
};

function peekInMemory(
  buckets: RateLimitBucketSpec[],
  nowMs: number,
): RateLimitOutcome {
  return buildOutcome(
    buckets,
    buckets.map((spec) => {
      const { store } = getStoreForScope(spec.scope);
      const active = (store.get(spec.key)?.timestamps ?? []).filter(
        (ts) => ts > nowMs - spec.windowMs,
      );
      return {
        ...spec,
        allowed: active.length < spec.limit,
        count: active.length,
        resetAtMs: (active[0] ?? nowMs) + spec.windowMs,
      };
    }),
    nowMs,
  );
}

/**
 * Shared Postgres fixed-window store (table `rate_limit_bucket`). Every app
 * instance pointing at the same database enforces one combined limit.
 */
export function createPostgresRateLimitStore(
  database: typeof rateLimitDb = rateLimitDb,
): RateLimitStore {
  return {
    async consume(buckets, nowMs) {
      const states = await consumeRateLimitBuckets(database, buckets, nowMs);
      return buildOutcome(buckets, states, nowMs);
    },
    async peek(buckets, nowMs) {
      const states = await peekRateLimitBuckets(database, buckets, nowMs);
      return buildOutcome(buckets, states, nowMs);
    },
  };
}

function buildOutcome(
  buckets: RateLimitBucketSpec[],
  states: Awaited<ReturnType<typeof consumeRateLimitBuckets>>,
  nowMs: number,
): RateLimitOutcome {
  const denied = states.find((state) => !state.allowed);
  const deniedSpec = denied && buckets[states.indexOf(denied)];
  if (denied && deniedSpec) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((denied.resetAtMs - nowMs) / 1000),
    );
    return {
      allowed: false,
      exceeded: {
        scope: deniedSpec.scope,
        limit: deniedSpec.limit,
        remaining: 0,
        resetAtMs: denied.resetAtMs,
        retryAfterSeconds,
      },
      headers: {
        "Retry-After": String(retryAfterSeconds),
        "X-RateLimit-Scope": deniedSpec.scope,
        "X-RateLimit-Limit": String(deniedSpec.limit),
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(Math.ceil(denied.resetAtMs / 1000)),
      },
    };
  }

  let tightest = states[0];
  for (const state of states) {
    if (
      tightest &&
      state.limit - state.count < tightest.limit - tightest.count
    ) {
      tightest = state;
    }
  }
  return {
    allowed: true,
    headers: {
      "X-RateLimit-Limit": String(tightest?.limit ?? 0),
      "X-RateLimit-Remaining": String(
        Math.max(0, (tightest?.limit ?? 0) - (tightest?.count ?? 0)),
      ),
      "X-RateLimit-Reset": String(
        Math.ceil((tightest?.resetAtMs ?? nowMs + 60_000) / 1000),
      ),
    },
  };
}

const postgresRateLimitStore = createPostgresRateLimitStore();
let rateLimitStoreTestOverride: RateLimitStore | null = null;

/** Swap the store in tests. A no-op in production. */
export function setRateLimitStoreForTest(store: RateLimitStore | null): void {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) {
    return;
  }
  rateLimitStoreTestOverride = store;
}

const STORE_UNAVAILABLE_RETRY_AFTER_SECONDS = 5;
export async function checkAndConsumeRateLimits(
  buckets: RateLimitBucketSpec[],
  nowMs = Date.now(),
  failureMode: RateLimitFailureMode = "closed",
): Promise<RateLimitOutcome> {
  const store = rateLimitStoreTestOverride ?? postgresRateLimitStore;
  try {
    // A stalled store counts as unavailable, so no limiter can queue requests.
    return await withRateLimitTimeout(store.consume(buckets, nowMs));
  } catch (error) {
    if (failureMode === "open") {
      logger.warn(
        "Rate-limit store unavailable; failing open for a low-risk limiter",
        error,
      );
      return { allowed: true, headers: {} };
    }
    logger.error("Rate-limit store unavailable; failing closed", error);
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "rate_limit.unavailable",
      message:
        "Rate limiting is temporarily unavailable. Please retry shortly.",
      headers: {
        "Retry-After": String(STORE_UNAVAILABLE_RETRY_AFTER_SECONDS),
      },
    });
  }
}

/**
 * Whether one more hit would fit, without recording it. Fails closed like
 * `checkAndConsumeRateLimits`. A store without `peek` (test doubles only)
 * is treated as allowing it.
 */
export async function checkRateLimits(
  buckets: RateLimitBucketSpec[],
  nowMs = Date.now(),
): Promise<RateLimitOutcome> {
  const store = rateLimitStoreTestOverride ?? postgresRateLimitStore;
  if (!store.peek) return { allowed: true, headers: {} };
  try {
    return await withRateLimitTimeout(store.peek(buckets, nowMs));
  } catch (error) {
    logger.error("Rate-limit store unavailable; failing closed", error);
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "rate_limit.unavailable",
      message:
        "Rate limiting is temporarily unavailable. Please retry shortly.",
      headers: {
        "Retry-After": String(STORE_UNAVAILABLE_RETRY_AFTER_SECONDS),
      },
    });
  }
}

const UNRESOLVED_CLIENT_IP_KEY = "unresolved";

/**
 * The IP part of an IP-scoped bucket key. In production an unresolvable
 * client IP is never a reason to skip the limit: those requests share one
 * conservative bucket. Outside production (no proxy, tests) the IP limit is
 * skipped as before. Header trust stays with TRUSTED_PROXY_PROVIDER.
 */
export function rateLimitIpKey(clientIp: string | null): string | null {
  if (clientIp) {
    return clientIp;
  }
  if (env.NODE_ENV !== NodeEnv.PRODUCTION) {
    return null;
  }
  if (!hasLoggedUnresolvedClientIp) {
    hasLoggedUnresolvedClientIp = true;
    logger.warn(
      "Unable to resolve client IP in production; applying a shared rate-limit bucket for unresolved clients. Set TRUSTED_PROXY_PROVIDER or expose socket remoteAddress.",
    );
  }
  return UNRESOLVED_CLIENT_IP_KEY;
}

export function throwRateLimitExceeded(exceeded: RateLimitExceededInfo): never {
  throw new HttpException(HttpStatusCode.TOO_MANY_REQUESTS, {
    code: "rate_limit.exceeded",
    message: `Rate limit exceeded for ${exceeded.scope}. Retry after ${exceeded.retryAfterSeconds} seconds.`,
    headers: {
      "Retry-After": String(exceeded.retryAfterSeconds),
      "X-RateLimit-Scope": exceeded.scope,
      "X-RateLimit-Limit": String(exceeded.limit),
      "X-RateLimit-Remaining": "0",
      "X-RateLimit-Reset": String(Math.ceil(exceeded.resetAtMs / 1000)),
    },
  });
}

export const GLOBAL_IP_LIMIT_PER_MINUTE = 300;

/**
 * Signed webhook deliveries per sender address and minute. Meta sends every
 * customer's Messenger, Instagram and WhatsApp webhooks from one shared pool
 * of addresses, each delivery authenticated by its HMAC signature: they get
 * their own bucket, so one busy workspace never throttles the others.
 */
export const SIGNED_WEBHOOK_IP_LIMIT_PER_MINUTE = 6000;

/**
 * Public API calls per sender address and minute when they carry a Wasil
 * API key. Zapier calls for every customer from one shared pool of
 * addresses; each call is limited per key behind this guard (and failed
 * keys per address), so these get their own bucket too. Lower than the
 * signed-webhook bucket: a key is checked against the database.
 */
export const API_KEY_IP_LIMIT_PER_MINUTE = 3000;

const API_KEY_PREFIX_PATTERN = /^Bearer\s+wasil_/i;

/** `/api/v1/*` (incl. the MCP server) with a `Bearer wasil_…` key. */
export function isApiKeyRequest(c: Context): boolean {
  return (
    c.req.path.startsWith("/api/v1/") &&
    API_KEY_PREFIX_PATTERN.test(c.req.header("authorization") ?? "")
  );
}

/** Webhook POSTs that are verified by an HMAC signature over the body. */
const SIGNED_WEBHOOK_PATHS = new Set([
  "/api/channels/meta/webhook",
  "/api/whatsapp/webhook",
]);

export function isSignedWebhookRequest(c: Context): boolean {
  return c.req.method === "POST" && SIGNED_WEBHOOK_PATHS.has(c.req.path);
}

/**
 * Applies the test-only IP_RATE_LIMIT_MULTIPLIER to the global per-IP limit.
 * It is ignored unless the app URL is local, so a stray value cannot relax a
 * real deployment.
 */
export function scaleGlobalIpLimit(
  limit: number,
  multiplier: number,
  appUrl: string | undefined,
): number {
  if (multiplier === 1) {
    return limit;
  }
  if (!isLocalAppUrl(appUrl)) {
    logger.warn(
      "IP_RATE_LIMIT_MULTIPLIER is ignored: the app URL is not local",
    );
    return limit;
  }
  logger.warn(
    `IP_RATE_LIMIT_MULTIPLIER=${multiplier}: global IP limit relaxed for local tests`,
  );
  return limit * multiplier;
}

export function createGlobalIpRateLimitMiddleware(
  options: {
    limit?: number;
    signedWebhookLimit?: number;
    apiKeyLimit?: number;
    windowMs?: number;
  } = {},
) {
  const limit =
    options.limit ??
    scaleGlobalIpLimit(
      GLOBAL_IP_LIMIT_PER_MINUTE,
      env.IP_RATE_LIMIT_MULTIPLIER,
      env.URL,
    );
  const signedWebhookLimit =
    options.signedWebhookLimit ?? SIGNED_WEBHOOK_IP_LIMIT_PER_MINUTE;
  const apiKeyLimit = options.apiKeyLimit ?? API_KEY_IP_LIMIT_PER_MINUTE;
  const windowMs = options.windowMs ?? 60_000;

  return createMiddleware(async (c, next) => {
    const ipKey = rateLimitIpKey(extractClientIpFromContext(c));
    if (ipKey === null) {
      await next();
      return;
    }

    // Fails open: a coarse flood guard in front of every route. The limiters
    // that protect auth, public chat and AI spend sit behind it and fail closed.
    const bucket = isSignedWebhookRequest(c)
      ? { key: `signed-webhook:ip:${ipKey}`, limit: signedWebhookLimit }
      : isApiKeyRequest(c)
        ? { key: `api-key:ip:${ipKey}`, limit: apiKeyLimit }
        : { key: `global:ip:${ipKey}`, limit };
    const outcome = await checkAndConsumeRateLimits(
      [{ scope: "ip", ...bucket, windowMs }],
      Date.now(),
      "open",
    );

    if (!outcome.allowed && outcome.exceeded) {
      throwRateLimitExceeded(outcome.exceeded);
    }

    await next();

    for (const [header, value] of Object.entries(outcome.headers)) {
      if (!c.res.headers.has(header)) {
        c.res.headers.set(header, value);
      }
    }
  });
}
