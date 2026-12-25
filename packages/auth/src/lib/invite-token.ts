import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

import { env } from "../env";

/**
 * Proof that a person opened an invitation sent to their email (issue #1030):
 * an expiry and an HMAC of it with the email, under a key of its own (HKDF
 * from BETTER_AUTH_SECRET), so nothing is stored. It is only ever put in the
 * emailed link, never in an API answer.
 */
const KEY_SALT = "baynun-signup-invite";
const KEY_INFO = "baynun-signup-invite-v1";
const TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

/** The query parameter of an invite link and the field of the sign-up body. */
export const INVITE_TOKEN_PARAM = "inviteToken";

let tokenKey: Buffer | null = null;

const sign = (email: string, expiresAt: string) => {
  tokenKey ??= Buffer.from(
    hkdfSync("sha256", env.BETTER_AUTH_SECRET, KEY_SALT, KEY_INFO, 32),
  );
  return createHmac("sha256", tokenKey)
    .update(`${expiresAt}:${email.trim().toLowerCase()}`)
    .digest("base64url");
};

export const createInviteToken = (email: string, now = new Date()) => {
  const expiresAt = String(
    Math.floor(now.getTime() / 1000) + TOKEN_TTL_SECONDS,
  );
  return `${expiresAt}.${sign(email, expiresAt)}`;
};

export const isInviteTokenValid = (
  email: string,
  token: unknown,
  now = new Date(),
) => {
  if (typeof token !== "string") return false;
  const [expiresAt = "", signature = ""] = token.split(".");
  const expected = Buffer.from(sign(email, expiresAt));
  const actual = Buffer.from(signature);
  return (
    expected.length === actual.length &&
    timingSafeEqual(expected, actual) &&
    Number(expiresAt) * 1000 > now.getTime()
  );
};

/** The token sent with an email sign-up, if any. */
export const readInviteToken = (body: unknown): unknown =>
  body && typeof body === "object"
    ? Reflect.get(body, INVITE_TOKEN_PARAM)
    : undefined;
