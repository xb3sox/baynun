import { Hono } from "hono";

import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { localize } from "../../middleware";
import { onError } from "../../utils/on-error";
import {
  checkAndConsumeRateLimits,
  extractClientIpFromContext,
  rateLimitIpKey,
  throwRateLimitExceeded,
} from "../abuse/rate-limiter";
import {
  receiveWhatsAppWebhook,
  safeErrorInfo,
  verifyWebhookSubscription,
} from "./service";

import type { Context } from "hono";

const VERIFY_ATTEMPTS_PER_IP_PER_MINUTE = 30;
// Meta sends a numeric challenge; anything else is never reflected.
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** Runs post-ack work (AI turns). Tests inject one they can await. */
export type BackgroundScheduler = (task: () => Promise<void>) => void;

const runDetached: BackgroundScheduler = (task) => {
  void task().catch((error: unknown) => {
    logger.error(safeErrorInfo(error), "WhatsApp AI turn failed");
  });
};

/** Keeps the turn alive on runtimes that offer `waitUntil` (edge, workers). */
function scheduleWithContext(c: Context, task: () => Promise<void>): boolean {
  let executionCtx: Context["executionCtx"] | null = null;
  try {
    executionCtx = c.executionCtx;
  } catch {
    // Node / Next.js route handler: no execution context.
  }
  if (!executionCtx) return false;
  executionCtx.waitUntil(
    task().catch((error: unknown) => {
      logger.error(safeErrorInfo(error), "WhatsApp AI turn failed");
    }),
  );
  return true;
}

/**
 * Public WhatsApp Cloud API webhook: `GET /webhook` verification handshake
 * and `POST /webhook` signed event receiver (issue #65). The 200 ack goes out
 * once messages are stored; AI turns run after it.
 */
export function createWhatsAppWebhookRouter(
  options: { schedule?: BackgroundScheduler } = {},
) {
  return new Hono()
    .use(localize)
    .onError(onError)
    .get("/webhook", async (c) => {
      const ipKey = rateLimitIpKey(extractClientIpFromContext(c));
      if (ipKey !== null) {
        const outcome = await checkAndConsumeRateLimits([
          {
            scope: "ip",
            key: `whatsapp:verify:ip:${ipKey}`,
            limit: VERIFY_ATTEMPTS_PER_IP_PER_MINUTE,
            windowMs: 60_000,
          },
        ]);
        if (!outcome.allowed && outcome.exceeded) {
          throwRateLimitExceeded(outcome.exceeded);
        }
      }

      const mode = c.req.query("hub.mode");
      const token = c.req.query("hub.verify_token");
      const challenge = c.req.query("hub.challenge");
      if (
        mode === "subscribe" &&
        token &&
        token.length <= 256 &&
        challenge &&
        CHALLENGE_PATTERN.test(challenge) &&
        (await verifyWebhookSubscription(token))
      ) {
        return c.text(challenge, 200);
      }
      return c.text("Forbidden", 403);
    })
    .post("/webhook", async (c) => {
      const signature = c.req.header("x-hub-signature-256");
      if (!signature) {
        throw new HttpException(HttpStatusCode.UNAUTHORIZED, {
          code: "whatsapp.invalid_signature",
          message: "Invalid or missing webhook signature",
        });
      }

      // The HMAC covers the exact bytes Meta sent, never a re-serialization.
      const rawBody = Buffer.from(await c.req.arrayBuffer());
      let payload: unknown;
      try {
        payload = JSON.parse(rawBody.toString("utf8"));
      } catch {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "whatsapp.invalid_payload",
          message: "Malformed webhook JSON",
        });
      }

      const receipt = await receiveWhatsAppWebhook({
        rawBody,
        signature,
        payload,
      }).catch((error: unknown) => {
        if (error instanceof HttpException) throw error;
        // Driver errors carry payload values: log the class only. Non-200
        // makes Meta redeliver; stored messages are deduplicated then.
        logger.error(safeErrorInfo(error), "WhatsApp webhook failed");
        throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
          code: "whatsapp.processing_failed",
          message: "Webhook could not be processed",
        });
      });
      if (receipt.turns.length > 0) {
        const turns = receipt.turns;
        const task = async () => {
          // Post-stream work (usage writes) of every turn stays inside the
          // batch's lifetime without delaying the next turn.
          const pending: Array<Promise<unknown>> = [];
          // Sequential: replies keep the visitor's message order.
          for (const turn of turns) {
            try {
              await turn((work) => {
                pending.push(work);
              });
            } catch (error) {
              logger.error(safeErrorInfo(error), "WhatsApp AI turn failed");
            }
          }
          await Promise.allSettled(pending);
        };
        if (options.schedule) options.schedule(task);
        else if (!scheduleWithContext(c, task)) runDetached(task);
      }

      // Acked 200 only when the whole batch is accounted for; otherwise
      // Meta redelivers and the already-stored messages are no-ops.
      if (receipt.failed > 0) {
        throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
          code: "whatsapp.processing_failed",
          message: "Webhook could not be processed",
        });
      }
      if (receipt.unconfigured > 0) {
        throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
          code: "whatsapp.not_configured",
          message: "WhatsApp webhook is not configured",
        });
      }
      return c.json({ received: true }, 200);
    });
}

export const whatsappWebhookRouter = createWhatsAppWebhookRouter();
