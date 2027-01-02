import { createAuthMiddleware } from "better-auth/api";

/**
 * Better Auth's own endpoints that change something read the session from the
 * database: the cookie copy is taken off the request before anything reads
 * it, so a session that was signed out changes nothing. Calls made by the
 * server itself carry no request; the API's middleware checked those.
 */
export const liveSessionBeforeHook = createAuthMiddleware(async (ctx) => {
  const { request, headers } = ctx;
  if (!request || !headers || ["GET", "HEAD"].includes(request.method)) return;
  const cookie = headers.get("cookie");
  const { name } = ctx.context.authCookies.sessionData;
  if (!cookie?.includes(name)) return;
  headers.set(
    "cookie",
    cookie
      .split(";")
      .map((pair) => pair.trim())
      // A large copy is split over `name.0`, `name.1`, ...
      .filter(
        (pair) => !pair.startsWith(`${name}=`) && !pair.startsWith(`${name}.`),
      )
      .join("; "),
  );
});
