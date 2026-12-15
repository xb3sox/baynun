import { createMiddleware } from "hono/factory";

import { Flag, isFlagEnabled } from "@workspace/flags";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

/**
 * Beta gate (#849): until Meta verifies the business (#68) and the
 * real-number test passes (#140), nothing can connect or change WhatsApp
 * while `NEXT_PUBLIC_FLAG_WHATSAPP_CONNECT` is off. Reads stay open so views
 * that list connections keep working.
 */
export const whatsappBetaGate = createMiddleware(async (c, next) => {
  const isRead = c.req.method === "GET" || c.req.method === "HEAD";
  if (!isRead && !isFlagEnabled(Flag.WHATSAPP_CONNECT)) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "WhatsApp is not available yet",
    });
  }
  await next();
});
