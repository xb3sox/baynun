const QUERY = /\?\S*/;
const RESET_TOKEN_IN_PATH = /(\/auth\/reset-password\/)[^/?#\s]+/;

/**
 * Request-log redaction: query strings carry sign-in tokens, OAuth codes and
 * provider messages, so none is logged. Also covers the token in a reset link.
 */
export function redactRequestLine(line: string): string {
  return line
    .replace(QUERY, "?[REDACTED]")
    .replace(RESET_TOKEN_IN_PATH, "$1[REDACTED]");
}
