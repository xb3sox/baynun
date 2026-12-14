/**
 * Push webhook verification for connected mailboxes (issue #523).
 *
 * Gmail: `users.watch` publishes to a Pub/Sub topic whose push subscription
 * posts here with a Google-signed OIDC token (RS256). We check signature,
 * issuer, audience, expiry and the subscription's service account.
 *
 * Outlook: a Graph subscription first echoes `validationToken`; each later
 * notification carries the `clientState` secret set on the subscription,
 * compared against its stored SHA-256.
 */
import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from "node:crypto";
import * as z from "zod";

import type { MailboxFetch } from "./providers";
import type { JsonWebKeyInput } from "node:crypto";

const GOOGLE_ISSUERS = new Set([
  "https://accounts.google.com",
  "accounts.google.com",
]);
const GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const CLOCK_SKEW_S = 300;
const MAX_JWT_LENGTH = 4096;
const KEYS_TTL_MS = 60 * 60 * 1000;
const KEYS_REFETCH_INTERVAL_MS = 60 * 1000;

/** A public signing key in JWK form. */
export type GoogleJwk = JsonWebKeyInput["key"];

export type GoogleKeyResolver = (kid: string) => Promise<GoogleJwk | null>;

export interface GmailPushAuthOptions {
  audience: string;
  serviceAccountEmail: string;
  resolveKey: GoogleKeyResolver;
}

const jwtHeaderSchema = z.object({
  alg: z.literal("RS256"),
  kid: z.string().min(1).max(128),
});

const googleClaimsSchema = z.object({
  iss: z.string(),
  aud: z.string(),
  email: z.string(),
  email_verified: z.literal(true),
  exp: z.number(),
  iat: z.number().optional(),
});

function decodeSegment(segment: string): unknown {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

/** True only for a valid Pub/Sub push token for this deployment. */
export async function verifyGmailPushToken(
  authorization: string | undefined,
  options: GmailPushAuthOptions,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!authorization?.startsWith("Bearer ")) return false;
  const token = authorization.slice("Bearer ".length).trim();
  if (token.length > MAX_JWT_LENGTH) return false;
  const [headerPart, claimsPart, signaturePart, extra] = token.split(".");
  if (!headerPart || !claimsPart || !signaturePart || extra !== undefined) {
    return false;
  }
  const header = jwtHeaderSchema.safeParse(decodeSegment(headerPart));
  if (!header.success) return false;
  const jwk = await options.resolveKey(header.data.kid).catch(() => null);
  if (!jwk) return false;
  let isSigned = false;
  try {
    isSigned = verify(
      "RSA-SHA256",
      Buffer.from(`${headerPart}.${claimsPart}`, "utf8"),
      createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(signaturePart, "base64url"),
    );
  } catch {
    return false;
  }
  if (!isSigned) return false;
  const claims = googleClaimsSchema.safeParse(decodeSegment(claimsPart));
  if (!claims.success) return false;
  const nowS = nowMs / 1000;
  return (
    GOOGLE_ISSUERS.has(claims.data.iss) &&
    claims.data.aud === options.audience &&
    claims.data.email === options.serviceAccountEmail &&
    claims.data.exp + CLOCK_SKEW_S > nowS &&
    (claims.data.iat === undefined || claims.data.iat - CLOCK_SKEW_S < nowS)
  );
}

const googleCertsSchema = z.object({
  keys: z.array(z.looseObject({ kid: z.string(), kty: z.literal("RSA") })),
});

/**
 * Google's signing keys, cached for an hour. Production only: tests pass
 * their own resolver.
 */
export function createGoogleKeyResolver(
  fetchImpl: MailboxFetch = (url, init) => fetch(url, init),
  now: () => number = Date.now,
): GoogleKeyResolver {
  let keys = new Map<string, GoogleJwk>();
  let expiresAt = 0;
  let lastFetchAt = Number.NEGATIVE_INFINITY;
  let inFlight: Promise<void> | null = null;

  async function load(): Promise<void> {
    lastFetchAt = now();
    const response = await fetchImpl(GOOGLE_CERTS_URL, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return;
    const parsed = googleCertsSchema.safeParse(await response.json());
    if (!parsed.success) return;
    keys = new Map(parsed.data.keys.map((key) => [key.kid, key as GoogleJwk]));
    expiresAt = now() + KEYS_TTL_MS;
  }

  return async (kid) => {
    const isStale = expiresAt <= now();
    // An unknown kid (rotation, or a forged token) refetches at most once
    // per interval, and concurrent callers share one request.
    const mayRefetch = now() - lastFetchAt >= KEYS_REFETCH_INTERVAL_MS;
    // Every refetch is throttled, a stale or failed one too (only the
    // first fetch is not), so an outage at Google never means a fetch per
    // push.
    if ((isStale || !keys.has(kid)) && mayRefetch) {
      inFlight ??= load()
        .catch(() => undefined)
        .finally(() => {
          inFlight = null;
        });
      await inFlight;
    }
    return keys.get(kid) ?? null;
  };
}

const gmailPushSchema = z.object({
  message: z.object({ data: z.string().min(1).max(4096) }),
});
const gmailPushDataSchema = z.object({
  emailAddress: z.string().email(),
  historyId: z.union([z.string().regex(/^\d{1,32}$/), z.number().int()]),
});

/** The mailbox and history id a Gmail push names; null when malformed. */
export function parseGmailPushNotification(
  body: unknown,
): { emailAddress: string; historyId: string } | null {
  const envelope = gmailPushSchema.safeParse(body);
  if (!envelope.success) return null;
  const data = gmailPushDataSchema.safeParse(
    decodeSegment(envelope.data.message.data),
  );
  if (!data.success) return null;
  return {
    emailAddress: data.data.emailAddress.trim().toLowerCase(),
    historyId: String(data.data.historyId),
  };
}

// ---------------------------------------------------------------------------
// Microsoft Graph
// ---------------------------------------------------------------------------

// Graph's validation tokens are short opaque text; nothing else is echoed.
const VALIDATION_TOKEN = /^[A-Za-z0-9 :._+/=-]{1,1024}$/;

/** The handshake token to echo back as text/plain; null to refuse. */
export function graphValidationToken(value: string | undefined): string | null {
  return value && VALIDATION_TOKEN.test(value) ? value : null;
}

/** A new subscription's clientState secret (Graph allows 128 chars). */
export function generateGraphClientState(): string {
  return randomBytes(32).toString("base64url");
}

export function hashGraphClientState(clientState: string): string {
  return createHash("sha256").update(clientState, "utf8").digest("hex");
}

/** Constant-time check of a notification's clientState. */
export function verifyGraphClientState(
  presented: string | undefined,
  storedHash: string | null,
): boolean {
  if (!presented || !storedHash) return false;
  const left = Buffer.from(hashGraphClientState(presented), "hex");
  const right = Buffer.from(storedHash, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

export interface GraphNotification {
  subscriptionId: string;
  clientState: string | undefined;
  changeType: string;
  messageId: string;
}

const graphNotificationSchema = z.object({
  subscriptionId: z.string().min(1).max(128),
  clientState: z.string().max(256).optional(),
  changeType: z.string().max(64),
  resourceData: z.object({ id: z.string().min(1).max(512) }),
});

/** Well-formed notifications of a Graph delivery; malformed ones dropped. */
export function parseGraphNotifications(body: unknown): GraphNotification[] {
  const envelope = z
    .object({ value: z.array(z.unknown()).max(1000) })
    .safeParse(body);
  if (!envelope.success) return [];
  return envelope.data.value.flatMap((item) => {
    const parsed = graphNotificationSchema.safeParse(item);
    if (!parsed.success) return [];
    return [
      {
        subscriptionId: parsed.data.subscriptionId,
        clientState: parsed.data.clientState,
        changeType: parsed.data.changeType,
        messageId: parsed.data.resourceData.id,
      },
    ];
  });
}
