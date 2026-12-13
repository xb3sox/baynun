import type { Hono } from "hono";

type ExecutionContext = NonNullable<Parameters<Hono["fetch"]>[2]>;

interface FetchableApp {
  fetch: Hono["fetch"];
}

/**
 * A `fetch` that hands requests straight to the API app instead of the
 * network. Server-side callers (server components) pass on the visitor's
 * headers; over HTTP the public URL took them back through the proxy, which
 * stamped the web server's own address, so every visitor's server render
 * shared one IP bucket. In process, the IP limiter reads the visitor's
 * trusted proxy headers, exactly as for the visitor's own requests.
 */
export const createInProcessFetch =
  (app: FetchableApp, executionCtx?: ExecutionContext): typeof fetch =>
  async (input, init) =>
    app.fetch(new Request(input, init), undefined, executionCtx);
