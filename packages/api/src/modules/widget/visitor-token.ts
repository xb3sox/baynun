import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

import { env } from "../../env";

/**
 * Expiring visitor tokens for the public widget and hosted chat (#47).
 *
 * Format: `v1.<exp>.<base64url(visitorId)>.<base64url(hmac)>`, where `exp` is
 * unix seconds. The workspace, agent and conversation ids are bound by the MAC
 * but not carried in the token.
 *
 * The MAC key is derived from BETTER_AUTH_SECRET with HKDF under labels of its
 * own, so a visitor token never shares a key with the auth layer. These labels
 * are new (#47); existing crypto ids (vault KEY_INFO/KEY_SALT, audit prefix)
 * are left unchanged (#28). Changing them invalidates every issued token.
 */
const VISITOR_KEY_SALT = "baynun-visitor-token";
const VISITOR_KEY_INFO = "baynun-visitor-v1";
const TOKEN_VERSION = "v1";

/** Default lifetime; every chat turn re-issues, so active sessions slide. */
export const VISITOR_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

let visitorKey: Buffer | null = null;

function getVisitorKey(): Buffer {
  visitorKey ??= Buffer.from(
    hkdfSync(
      "sha256",
      env.BETTER_AUTH_SECRET,
      VISITOR_KEY_SALT,
      VISITOR_KEY_INFO,
      32,
    ),
  );
  return visitorKey;
}

export interface VisitorTokenScope {
  workspaceId: string;
  agentId: string;
  conversationId: string;
}

const nowSeconds = (now: number) => Math.floor(now / 1000);

function sign(scope: VisitorTokenScope, visitorId: string, exp: number) {
  return createHmac("sha256", getVisitorKey())
    .update(
      JSON.stringify([
        VISITOR_KEY_INFO,
        scope.workspaceId,
        scope.agentId,
        scope.conversationId,
        visitorId,
        exp,
      ]),
    )
    .digest();
}

export function issueVisitorToken(
  scope: VisitorTokenScope,
  visitorId: string,
  now: number = Date.now(),
  ttlSeconds: number = VISITOR_TOKEN_TTL_SECONDS,
): string {
  const exp = nowSeconds(now) + ttlSeconds;
  const id = Buffer.from(visitorId, "utf8").toString("base64url");
  const sig = sign(scope, visitorId, exp).toString("base64url");
  return `${TOKEN_VERSION}.${exp}.${id}.${sig}`;
}

/** The token's visitor id and expiry when it is genuine, in scope and unexpired; otherwise null. */
export function verifyIssuedVisitorToken(
  scope: VisitorTokenScope,
  token: string | undefined,
  now: number = Date.now(),
): { visitorId: string; exp: number } | null {
  // Covers any accepted visitor id (128 UTF-16 units, at most 384 UTF-8 bytes).
  if (!token || token.length > 1024) return null;
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== TOKEN_VERSION) return null;
  const [, rawExp = "", rawId = "", rawSig = ""] = parts;
  if (!/^[1-9]\d{0,11}$/.test(rawExp)) return null;
  const exp = Number(rawExp);
  const idBytes = Buffer.from(rawId, "base64url");
  const actual = Buffer.from(rawSig, "base64url");
  // Canonical encodings only, so one token has exactly one spelling.
  if (
    idBytes.toString("base64url") !== rawId ||
    actual.toString("base64url") !== rawSig
  ) {
    return null;
  }
  const visitorId = idBytes.toString("utf8");
  // Malformed UTF-8 would decode lossily (U+FFFD); require an exact round trip.
  if (!visitorId || !Buffer.from(visitorId, "utf8").equals(idBytes)) {
    return null;
  }

  const expected = sign(scope, visitorId, exp);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }
  if (exp <= nowSeconds(now)) return null;
  return { visitorId, exp };
}

/** Past half its lifetime: worth re-issuing on a read so an open widget keeps working. */
export function shouldRefreshVisitorToken(
  exp: number,
  now: number = Date.now(),
): boolean {
  return exp - nowSeconds(now) < VISITOR_TOKEN_TTL_SECONDS / 2;
}
