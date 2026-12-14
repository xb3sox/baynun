import { createMiddleware } from "hono/factory";

import { HttpStatusCode, NodeEnv } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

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

/** Answers 404 (as if the route did not exist) while the flag is off. */
export const requireZapierEnabled = createMiddleware(async (_c, next) => {
  if (!isZapierEnabled()) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Not found",
    });
  }
  await next();
});
