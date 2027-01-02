import { ERROR_MESSAGES } from "@workspace/auth";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** The code of the server's answer; the auth client wraps it in `error`. */
const codeOf = (error: unknown) => {
  if (!isRecord(error)) return null;
  return isRecord(error.error) ? error.error.code : error.code;
};

/** The server refused the password itself, not the request. */
export const isWrongPassword = (error: unknown) =>
  codeOf(error) === "INVALID_PASSWORD";

/** The six digits are not the ones the authenticator app shows. */
export const isWrongCode = (error: unknown) =>
  codeOf(error) === ERROR_MESSAGES.INVALID_CODE;
