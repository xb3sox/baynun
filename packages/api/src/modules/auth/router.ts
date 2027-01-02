import { Hono } from "hono";

import { ERROR_MESSAGES } from "@workspace/auth";
import {
  auth,
  CLIENT_IP_HEADER,
  runWithWaitUntil,
} from "@workspace/auth/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException, isHttpStatus } from "@workspace/shared/utils";

import { validate } from "../../middleware";
import { rebuildRequest } from "../../utils/request";
import { extractClientIpFromContext } from "../abuse/rate-limiter";
import { getInvitationStatus, invitationLinkSchema } from "./invitation-status";

import type { AuthErrorCode } from "@workspace/auth";
import type { Context } from "hono";

/** Keeps emails sent after the answer alive (Next.js maps it to `after`). */
const getWaitUntil = (c: Context) => {
  try {
    const { executionCtx } = c;
    return (task: Promise<unknown>) => executionCtx.waitUntil(task);
  } catch {
    // Node / test runtime: no execution context.
    return undefined;
  }
};

const answerWithBetterAuth = async (c: Context) => {
  // Hand Better Auth the IP resolved under TRUSTED_PROXY_PROVIDER, never a
  // client-supplied value for the internal header.
  const headers = new Headers(c.req.raw.headers);
  headers.delete(CLIENT_IP_HEADER);
  const clientIp = extractClientIpFromContext(c);
  if (clientIp) {
    headers.set(CLIENT_IP_HEADER, clientIp);
  }
  // Rebuild from fields: `new Request(c.req.raw, …)` fails on the Proxy that
  // Next.js route handlers wrap the request in.
  const res = await runWithWaitUntil(getWaitUntil(c), () =>
    auth.handler(rebuildRequest(c.req.raw, { headers })),
  );

  if (["2", "3"].includes(res.status.toString().slice(0, 1))) {
    return res;
  }

  const text = await res.text();
  const json = (() => {
    try {
      return JSON.parse(text) as { code: AuthErrorCode; message: string };
    } catch {
      return null;
    }
  })();

  // Better Auth signals rate limits with X-Retry-After; expose the standard header.
  const retryAfter = res.headers.get("x-retry-after");
  const errorHeaders =
    res.status === HttpStatusCode.TOO_MANY_REQUESTS && retryAfter
      ? { "Retry-After": retryAfter }
      : undefined;

  throw new HttpException(
    isHttpStatus(res.status)
      ? res.status
      : HttpStatusCode.INTERNAL_SERVER_ERROR,
    {
      ...(json
        ? json.code in ERROR_MESSAGES
          ? {
              code: ERROR_MESSAGES[json.code as keyof typeof ERROR_MESSAGES],
            }
          : json
        : {}),
      // The path limits answer in English and with no code.
      ...(res.status === HttpStatusCode.TOO_MANY_REQUESTS && !json?.code
        ? { code: "auth:error.code.tooManyAttempts", message: undefined }
        : {}),
      headers: errorHeaders,
    },
  );
};

export const authRouter = new Hono()
  // Before Better Auth, which answers every other path here.
  .post(
    "/invitation-status",
    validate("json", invitationLinkSchema),
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json({ status: await getInvitationStatus(c.req.valid("json")) });
    },
  )
  .on(["GET", "POST"], "*", answerWithBetterAuth);
