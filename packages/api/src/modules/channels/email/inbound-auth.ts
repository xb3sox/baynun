/**
 * Inbound email delivery authentication (issue #459).
 *
 * The URL token only says which inbox a delivery is for, and every admin of
 * that workspace sees it. A delivery is accepted only when the deployment's
 * inbound provider signed it, with a key no workspace admin holds:
 *
 * - a signing relay (any provider, JSON or form body): `X-Baynun-Signature:
 *   t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>." + raw body>` with
 *   `EMAIL_INBOUND_SIGNING_SECRET` (the format of Baynun's outbound webhooks);
 * - SendGrid Inbound Parse with a signature security policy: ECDSA P-256 over
 *   `<timestamp><raw body>` (`X-Twilio-Email-Event-Webhook-Signature` and
 *   `-Timestamp`), checked with `EMAIL_INBOUND_SENDGRID_PUBLIC_KEY`.
 *
 * A redelivered email is a no-op (its Message-ID is already stored), so the
 * timestamp windows only bound how long a captured delivery stays usable.
 */
import {
  createHmac,
  createPublicKey,
  timingSafeEqual,
  verify,
} from "node:crypto";

export const INBOUND_SIGNATURE_HEADER = "x-baynun-signature";
export const SENDGRID_SIGNATURE_HEADER =
  "x-twilio-email-event-webhook-signature";
export const SENDGRID_TIMESTAMP_HEADER =
  "x-twilio-email-event-webhook-timestamp";

/** A relay signs each request as it sends it. */
const RELAY_TOLERANCE_SECONDS = 5 * 60;
/** SendGrid retries a failed delivery for up to 3 days. */
const SENDGRID_TOLERANCE_SECONDS = 3 * 24 * 60 * 60 + 60 * 60;
const UNIX_SECONDS = /^\d{1,12}$/;
const HEX_SHA256 = /^[0-9a-f]{64}$/i;

export interface InboundAuthConfig {
  /** HMAC key shared with the deployment's signing relay. */
  signingSecret?: string;
  /** SendGrid security policy public key (base64 DER, or PEM). */
  sendgridPublicKey?: string;
}

export function isInboundAuthConfigured(config: InboundAuthConfig): boolean {
  return Boolean(config.signingSecret || config.sendgridPublicKey);
}

function relayDigest(
  secret: string,
  body: Uint8Array | string,
  timestampSeconds: number,
): Buffer {
  return createHmac("sha256", secret)
    .update(`${timestampSeconds}.`)
    .update(body)
    .digest();
}

/** The `X-Baynun-Signature` value a relay sends with `body`. */
export function signInboundDelivery(
  secret: string,
  body: Uint8Array | string,
  timestampSeconds: number,
): string {
  const digest = relayDigest(secret, body, timestampSeconds).toString("hex");
  return `t=${timestampSeconds},v1=${digest}`;
}

function isFresh(
  timestamp: string,
  nowMs: number,
  toleranceSeconds: number,
): boolean {
  if (!UNIX_SECONDS.test(timestamp)) return false;
  return Math.abs(nowMs / 1000 - Number(timestamp)) <= toleranceSeconds;
}

function verifyRelaySignature(
  secret: string,
  body: Uint8Array,
  header: string | undefined,
  nowMs: number,
): boolean {
  if (!header) return false;
  const parts = new Map(
    header.split(",").map((part) => {
      const [key, ...rest] = part.split("=");
      return [key?.trim() ?? "", rest.join("=").trim()] as const;
    }),
  );
  const timestamp = parts.get("t") ?? "";
  const given = parts.get("v1") ?? "";
  if (!HEX_SHA256.test(given)) return false;
  if (!isFresh(timestamp, nowMs, RELAY_TOLERANCE_SECONDS)) return false;
  return timingSafeEqual(
    Buffer.from(given, "hex"),
    relayDigest(secret, body, Number(timestamp)),
  );
}

function verifySendgridSignature(
  publicKey: string,
  body: Uint8Array,
  signature: string | undefined,
  timestamp: string | undefined,
  nowMs: number,
): boolean {
  if (!signature || !timestamp) return false;
  if (!isFresh(timestamp, nowMs, SENDGRID_TOLERANCE_SECONDS)) return false;
  try {
    const key = publicKey.includes("-----BEGIN")
      ? createPublicKey(publicKey)
      : createPublicKey({
          key: Buffer.from(publicKey, "base64"),
          format: "der",
          type: "spki",
        });
    return verify(
      "sha256",
      Buffer.concat([Buffer.from(timestamp, "utf8"), body]),
      key,
      Buffer.from(signature, "base64"),
    );
  } catch {
    // A malformed key or signature never authenticates.
    return false;
  }
}

/** Whether the inbound provider signed this exact request body. */
export function verifyInboundDelivery(input: {
  body: Uint8Array;
  header: (name: string) => string | undefined;
  config: InboundAuthConfig;
  nowMs?: number;
}): boolean {
  const { body, header, config } = input;
  const nowMs = input.nowMs ?? Date.now();
  if (
    config.signingSecret &&
    verifyRelaySignature(
      config.signingSecret,
      body,
      header(INBOUND_SIGNATURE_HEADER),
      nowMs,
    )
  ) {
    return true;
  }
  return Boolean(
    config.sendgridPublicKey &&
    verifySendgridSignature(
      config.sendgridPublicKey,
      body,
      header(SENDGRID_SIGNATURE_HEADER),
      header(SENDGRID_TIMESTAMP_HEADER),
      nowMs,
    ),
  );
}
