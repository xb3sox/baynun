const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * Why the server refused, in the person's language, or null when it did not
 * answer. The auth client wraps the server's answer in `error`.
 */
export function authErrorMessage(error: unknown): string | null {
  const answer = isRecord(error) ? error.error : undefined;
  return isRecord(answer) && typeof answer.message === "string"
    ? answer.message || null
    : null;
}
