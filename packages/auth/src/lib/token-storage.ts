/**
 * How one-time sign-in secrets are kept in the `verification` table.
 * Hashed, so reading the database is not enough to sign in as someone:
 * the usable token or code only ever exists in the email.
 */
export const MAGIC_LINK_TOKEN_STORAGE = "hashed";
export const SIGN_IN_OTP_STORAGE = "hashed";
