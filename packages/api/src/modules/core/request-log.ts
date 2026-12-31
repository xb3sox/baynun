const QUERY = /(?:[?#;&]|%3f|%23)\S*/i;
const TOKEN_IN_PATH = /(\/(?:demo|reset(?:-|%2d)password)\/+)[^/?\s]+/i;

/**
 * Request-log redaction: query strings carry sign-in tokens, OAuth codes and
 * provider messages, so none is logged. Also covers the token in the path of
 * a reset link and a demo link.
 */
export function redactRequestLine(line: string): string {
  return line
    .replace(QUERY, "?[REDACTED]")
    .replace(TOKEN_IN_PATH, "$1[REDACTED]");
}
