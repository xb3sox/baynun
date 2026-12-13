import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { MAX_RAW_UPLOAD_REQUEST_BYTES } from "../chat/attachments";

/** Default for authenticated JSON APIs (knowledge text sources allow 500k chars). */
export const DEFAULT_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
/** Public widget routes: one chat turn (legacy clients may resend a transcript). */
export const WIDGET_BODY_LIMIT_BYTES = 512 * 1024;
/** WhatsApp Cloud API webhook: Meta payloads are small JSON batches. */
export const WHATSAPP_WEBHOOK_BODY_LIMIT_BYTES = 1024 * 1024;
/**
 * Inbound email parse webhook: SendGrid posts attachments inline (its own
 * cap is 30 MB), so a customer email with a screenshot must still fit.
 */
export const EMAIL_INBOUND_BODY_LIMIT_BYTES = 30 * 1024 * 1024;

// Only attachment uploads (widget and dashboard chat) get the larger cap.
const UPLOAD_PATH_PATTERN = /\/conversations\/[^/]+\/attachments\/?$/;

const throwBodyTooLarge = (maxSize: number): never => {
  throw new HttpException(HttpStatusCode.PAYLOAD_TOO_LARGE, {
    code: "request.body_too_large",
    message: `Request body exceeds the ${maxSize} byte limit`,
  });
};

const createLimiter = (maxSize: number) =>
  bodyLimit({ maxSize, onError: () => throwBodyTooLarge(maxSize) });

const defaultLimiter = createLimiter(DEFAULT_BODY_LIMIT_BYTES);
const widgetLimiter = createLimiter(WIDGET_BODY_LIMIT_BYTES);
const uploadLimiter = createLimiter(MAX_RAW_UPLOAD_REQUEST_BYTES);
const whatsappLimiter = createLimiter(WHATSAPP_WEBHOOK_BODY_LIMIT_BYTES);
const emailInboundLimiter = createLimiter(EMAIL_INBOUND_BODY_LIMIT_BYTES);

/** Caps request bodies in bytes before any route parses them (413 otherwise). */
export const requestBodyLimit = createMiddleware((c, next) => {
  if (c.req.method === "POST" && UPLOAD_PATH_PATTERN.test(c.req.path)) {
    return uploadLimiter(c, next);
  }
  if (c.req.path.startsWith("/api/whatsapp/")) {
    return whatsappLimiter(c, next);
  }
  if (
    c.req.method === "POST" &&
    c.req.path.startsWith("/api/channels/email/inbound/")
  ) {
    return emailInboundLimiter(c, next);
  }
  if (c.req.path.startsWith("/api/widget/")) {
    return widgetLimiter(c, next);
  }
  return defaultLimiter(c, next);
});
