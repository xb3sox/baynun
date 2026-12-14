import { createMiddleware } from "hono/factory";

import { NodeEnv } from "@workspace/shared/constants";

import { env } from "../../env";

let zapierEnabledTestOverride: boolean | null = null;

/** The Zapier app (issue #495) ships dark: on only with ZAPIER_ENABLED=true. */
export function isZapierEnabled(): boolean {
  return (zapierEnabledTestOverride ?? env.ZAPIER_ENABLED) === true;
}

/** Test hook; ignored in production. */
export function setZapierEnabledForTest(value: boolean | null): void {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) return;
  zapierEnabledTestOverride = value;
}

/**
 * While the flag is off, answers exactly like a route that does not exist,
 * before any key check, so nothing tells the two apart.
 */
export const requireZapierEnabled = createMiddleware(async (c, next) => {
  if (!isZapierEnabled()) return c.notFound();
  await next();
});

/** Public API paths that only exist while the Zapier app is on. */
export const ZAPIER_API_PATHS: ReadonlySet<string> = new Set([
  "/api/v1/me",
  "/api/v1/agents",
  "/api/v1/hooks",
  "/api/v1/hooks/{hookId}",
  "/api/v1/hooks/sample",
  "/api/v1/knowledge/text",
]);
