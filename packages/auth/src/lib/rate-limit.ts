import {
  consumeRateLimitBuckets,
  rateLimitDb,
  withRateLimitTimeout,
} from "@workspace/db/rate-limit";
import { logger } from "@workspace/shared/logger";
import { isLocalAppUrl } from "@workspace/shared/utils";

import { env } from "../env";

import type { RateLimitBucketInput } from "@workspace/db/rate-limit";
import type { BetterAuthOptions } from "better-auth";

/**
 * Internal header carrying the client IP the API resolved under
 * TRUSTED_PROXY_PROVIDER. The API router strips any client-sent copy and sets
 * it before calling the Better Auth handler, so Better Auth never trusts raw
 * forwarding headers itself. When it is absent in production, Better Auth
 * falls back to one shared bucket per path (fail conservative).
 */
export const CLIENT_IP_HEADER = "x-baynun-client-ip";

const STORE_UNAVAILABLE_RETRY_AFTER_SECONDS = 5;

type AuthRateLimitStorage = NonNullable<
  NonNullable<BetterAuthOptions["rateLimit"]>["customStorage"]
>;

/**
 * Better Auth storage on the shared Postgres `rate_limit_bucket` table, so
 * brute-force limits hold across instances and deploys. Fails closed: if the
 * store is unreachable the request is rejected with 429 rather than allowed.
 */
/**
 * Better Auth keys buckets as `ip|path`. The reset-password callback carries
 * the live reset token in its path; keep tokens out of the table and give the
 * route one bucket per IP.
 */
export const normalizeAuthRateLimitKey = (key: string) =>
  key.replace(/\|\/reset-password\/[^/?#]+$/, "|/reset-password/:token");

const consumeBuckets = async (
  buckets: Omit<RateLimitBucketInput, "scope">[],
) => {
  const nowMs = Date.now();
  try {
    const states = await withRateLimitTimeout(
      consumeRateLimitBuckets(
        rateLimitDb,
        buckets.map((bucket) => ({ ...bucket, scope: "auth" })),
        nowMs,
      ),
    );
    const blocked = states.filter((state) => !state.allowed);
    if (states.length > 0 && blocked.length === 0) {
      return { allowed: true, retryAfter: null };
    }
    const resetAtMs = Math.max(
      nowMs,
      ...blocked.map((state) => state.resetAtMs),
    );
    return {
      allowed: false,
      retryAfter: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
    };
  } catch (error) {
    logger.error("Auth rate-limit store unavailable; failing closed", error);
    return {
      allowed: false,
      retryAfter: STORE_UNAVAILABLE_RETRY_AFTER_SECONDS,
    };
  }
};

export const authRateLimitStorage: AuthRateLimitStorage = {
  consume: (key, rule) =>
    consumeBuckets([
      {
        key: normalizeAuthRateLimitKey(key),
        limit: rule.max,
        windowMs: rule.window * 1000,
      },
    ]),
};

/** Invitation emails one workspace may send to one address in a day. */
export const INVITATION_EMAILS_PER_RECIPIENT_PER_DAY = 5;
/** Invitation emails one workspace may send in a day. */
export const INVITATION_EMAILS_PER_WORKSPACE_PER_DAY = 100;

/** Counts one invitation email; `recipient` is a hash, never the address. */
export const consumeInvitationEmailBuckets = (
  organizationId: string,
  recipient: string,
) =>
  consumeBuckets(
    [
      {
        key: `invitation-email|${organizationId}|${recipient}`,
        limit: INVITATION_EMAILS_PER_RECIPIENT_PER_DAY,
      },
      {
        key: `invitation-email|${organizationId}`,
        limit: INVITATION_EMAILS_PER_WORKSPACE_PER_DAY,
      },
    ].map((bucket) => ({ ...bucket, windowMs: 24 * 60 * 60 * 1000 })),
  );

type Rule = { window: number; max: number };

/**
 * Applies the test-only AUTH_RATE_LIMIT_MULTIPLIER. It is ignored unless the
 * app URL is local, so a stray value cannot relax a real deployment.
 */
export const scaleRules = <T extends Record<string, Rule>>(
  rules: T,
  multiplier: number,
  appUrl: string | undefined,
): T => {
  if (multiplier === 1) {
    return rules;
  }
  if (!isLocalAppUrl(appUrl)) {
    logger.warn(
      "AUTH_RATE_LIMIT_MULTIPLIER is ignored: the app URL is not local",
    );
    return rules;
  }
  logger.warn(
    `AUTH_RATE_LIMIT_MULTIPLIER=${multiplier}: auth limits relaxed for local tests`,
  );
  return Object.fromEntries(
    Object.entries(rules).map(([path, rule]) => [
      path,
      { ...rule, max: rule.max * multiplier },
    ]),
  ) as T;
};

/**
 * Better Auth rate limits (window in seconds, per client IP and path). Enabled
 * in production by Better Auth's default; tests opt in explicitly.
 *
 * Custom rules override Better Auth's built-in and plugin rules, so they only
 * tighten the password endpoints and workspace invitations. Magic link (5/60s), email OTP (3/60s), 2FA
 * (3/10s), verification email and forget-password (3/60s) keep their stricter
 * Better Auth defaults, now on the shared store.
 */
export const authRateLimit = {
  // Other endpoints keep Better Auth's default (100 per 10s), which session
  // polling behind a shared NAT needs.
  customStorage: authRateLimitStorage,
  customRules: scaleRules(
    {
      "/sign-in/email": { window: 60, max: 5 },
      "/sign-up/email": { window: 60, max: 3 },
      "/request-password-reset": { window: 300, max: 3 },
      "/reset-password": { window: 300, max: 5 },
      "/organization/invite-member": { window: 600, max: 30 },
    },
    env.AUTH_RATE_LIMIT_MULTIPLIER,
    process.env.URL,
  ),
} satisfies NonNullable<BetterAuthOptions["rateLimit"]>;
