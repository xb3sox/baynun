import { createMiddleware } from "hono/factory";

import { UNSUBSCRIBE_STYLE_HASH } from "./modules/escalation/unsubscribe-page";

/**
 * API responses are JSON (plus one plain unsubscribe page): they load nothing
 * and must never be framed. Set after `next()` so error and rate-limit
 * responses get it too. CORS is handled separately and stays as it is.
 */
export const API_CONTENT_SECURITY_POLICY =
  "default-src 'none'; frame-ancestors 'none'";

/** The unsubscribe page may use its own style block, known by its hash. */
const UNSUBSCRIBE_CONTENT_SECURITY_POLICY = `default-src 'none'; style-src '${UNSUBSCRIBE_STYLE_HASH}'; frame-ancestors 'none'`;
const UNSUBSCRIBE_PATH = /^\/api\/escalation\/unsubscribe\/[^/]+$/;

const trySetHeaders = (headers: Headers, path: string) => {
  try {
    headers.set(
      "Content-Security-Policy",
      UNSUBSCRIBE_PATH.test(path)
        ? UNSUBSCRIBE_CONTENT_SECURITY_POLICY
        : API_CONTENT_SECURITY_POLICY,
    );
    headers.set("X-Frame-Options", "DENY");
    return true;
  } catch {
    return false;
  }
};

export const apiSecurityHeaders = createMiddleware(async (c, next) => {
  await next();
  // Responses such as `Response.redirect()` have immutable headers.
  if (!trySetHeaders(c.res.headers, c.req.path)) {
    c.res = new Response(c.res.body, c.res);
    trySetHeaders(c.res.headers, c.req.path);
  }
});
