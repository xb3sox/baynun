import { tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { APIError } from "better-auth/api";

import { logger } from "@workspace/shared/logger";

import type { BetterAuthPlugin } from "better-auth";

/**
 * Issue #913: reject known-breached passwords (NIST SP 800-63B, OWASP ASVS
 * V6.2) via the free Have I Been Pwned range API. k-anonymity: only the first
 * 5 hex chars of the SHA-1 hash leave the server; the match runs locally.
 *
 * Better Auth's built-in `haveIBeenPwned` plugin fails closed (500 when the API
 * is down) and has no timeout, so sign-up would depend on a third party. This
 * plugin fails open instead: on error or timeout the password is allowed and a
 * warning is logged.
 */
const RANGE_API_URL = "https://api.pwnedpasswords.com/range/";
const RANGE_API_TIMEOUT_MS = 3_000;

export const BREACHED_PASSWORD_ERROR_CODES = {
  PASSWORD_COMPROMISED: {
    code: "PASSWORD_COMPROMISED",
    message:
      "This password has appeared in a known data breach. Please choose a different password.",
  },
} as const;

/** Endpoints that set a new password. */
export const BREACHED_PASSWORD_PATHS: ReadonlySet<string> = new Set([
  "/sign-up/email",
  "/change-password",
  "/reset-password",
  "/email-otp/reset-password",
  "/admin/create-user",
  "/admin/set-user-password",
]);

/** Whether the password is in the breached corpus; `false` if the API fails. */
export const isPasswordBreached = async (password: string) => {
  const hash = await sha1Hex(password);
  const prefix = hash.slice(0, 5);
  const suffix = hash.slice(5);

  try {
    const response = await fetch(`${RANGE_API_URL}${prefix}`, {
      headers: { "Add-Padding": "true" },
      signal: AbortSignal.timeout(RANGE_API_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Range API responded ${response.status}`);
    }
    return hasSuffix(await response.text(), suffix);
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : String(error) },
      "Breached-password check unavailable; allowing password (fail-open)",
    );
    return false;
  }
};

/**
 * Throws `PASSWORD_COMPROMISED` when `path` sets a password found in the
 * breached corpus. Other paths (and no endpoint, e.g. the seed script) pass.
 */
export const assertPasswordNotBreached = async (
  path: string | undefined,
  password: string,
) => {
  if (!path || !BREACHED_PASSWORD_PATHS.has(path)) {
    return;
  }
  if (await isPasswordBreached(password)) {
    throw new APIError(
      "BAD_REQUEST",
      BREACHED_PASSWORD_ERROR_CODES.PASSWORD_COMPROMISED,
    );
  }
};

/**
 * Checks at hash time, like Better Auth's own plugin: hashing runs only after
 * the endpoint validated the body, session, current password or reset token,
 * so unauthenticated or invalid requests never reach the range API.
 */
export const breachedPassword = ({ enabled }: { enabled: boolean }) =>
  ({
    id: "breached-password",
    init: (ctx) => {
      if (!enabled) {
        return {};
      }
      const { hash } = ctx.password;
      return {
        context: {
          password: {
            ...ctx.password,
            hash: async (password: string) => {
              await assertPasswordNotBreached(
                tryGetCurrentAuthEndpointContext()?.path,
                password,
              );
              return hash(password);
            },
          },
        },
      };
    },
    $ERROR_CODES: BREACHED_PASSWORD_ERROR_CODES,
  }) satisfies BetterAuthPlugin;

const sha1Hex = async (value: string) => {
  const digest = await crypto.subtle.digest(
    "SHA-1",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  )
    .join("")
    .toUpperCase();
};

const hasSuffix = (body: string, suffix: string) =>
  body.split(/\r?\n/).some((line) => {
    const [entry, count] = line.trim().split(":");
    return entry?.toUpperCase() === suffix && Number(count) > 0;
  });
