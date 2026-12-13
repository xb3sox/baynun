import { Hono } from "hono";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../../env";
import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUserOnWrites,
  localize,
  validate,
} from "../../../middleware";
import { onError } from "../../../utils/on-error";
import {
  checkAndConsumeRateLimits,
  throwRateLimitExceeded,
} from "../../abuse/rate-limiter";
import { extractRequestAuditMeta } from "../../audit/service";
import { safeErrorInfo } from "../../whatsapp/service";
import { parseTelegramUpdate } from "./parse";
import {
  authenticateTelegramWebhook,
  BOT_TOKEN_PATTERN,
  connectTelegramBot,
  disconnectTelegramBot,
  listTelegramChannels,
  readTelegramImage,
  runTelegramTurn,
  serializeTelegramChannel,
  storeTelegramUpdate,
} from "./service";

import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

const UPDATES_PER_CHANNEL_PER_MINUTE = 600;

/** Runs post-ack work (AI turns, sends). Tests inject one they can await. */
export type TelegramBackgroundScheduler = (task: () => Promise<void>) => void;

function logTurnFailure(error: unknown): void {
  logger.error(safeErrorInfo(error), "Telegram turn failed");
}

const runDetached: TelegramBackgroundScheduler = (task) => {
  void task().catch(logTurnFailure);
};

/**
 * Keeps the turn alive after the ack through the runtime's `waitUntil`
 * (Next.js maps it to `after`); false when there is no execution context.
 */
function scheduleWithContext(c: Context, task: () => Promise<void>): boolean {
  let executionCtx: Context["executionCtx"] | null = null;
  try {
    executionCtx = c.executionCtx;
  } catch {
    // Node / test runtime: no execution context.
  }
  if (!executionCtx) return false;
  executionCtx.waitUntil(task().catch(logTurnFailure));
  return true;
}

function unauthorized(): HttpException {
  // Same answer for an unknown channel and a wrong secret: no tenant leak.
  return new HttpException(HttpStatusCode.UNAUTHORIZED, {
    code: "telegram.invalid_secret",
    message: "Invalid or missing webhook secret",
  });
}

/**
 * Public Telegram webhook: `POST /webhook/:channelId`. Only a delivery
 * carrying that channel's secret token is read; the 200 ack goes out once
 * the update is stored, and the AI turn and sends run after it. A non-200
 * makes Telegram redeliver; a stored update is then a no-op.
 */
export function createTelegramWebhookRouter(
  options: { schedule?: TelegramBackgroundScheduler } = {},
) {
  return new Hono()
    .use(localize)
    .onError(onError)
    .post("/webhook/:channelId", async (c) => {
      const channel = await authenticateTelegramWebhook(
        c.req.param("channelId"),
        c.req.header("x-telegram-bot-api-secret-token"),
      );
      if (!channel) throw unauthorized();

      const outcome = await checkAndConsumeRateLimits([
        {
          scope: "workspace",
          key: `telegram:webhook:${channel.id}`,
          limit: UPDATES_PER_CHANNEL_PER_MINUTE,
          windowMs: 60_000,
        },
      ]);
      if (!outcome.allowed && outcome.exceeded) {
        throwRateLimitExceeded(outcome.exceeded);
      }

      let payload: unknown;
      try {
        payload = await c.req.json();
      } catch {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "telegram.invalid_payload",
          message: "Malformed update JSON",
        });
      }
      const update = parseTelegramUpdate(payload);
      // Updates the inbox does not use are acknowledged and dropped.
      if (!update) return c.json({ received: true, stored: false }, 200);

      const stored = await storeTelegramUpdate(channel, update).catch(
        (error: unknown) => {
          // Driver errors carry payload values: log the class only.
          logger.error(
            { ...safeErrorInfo(error), channelId: channel.id },
            "Telegram update could not be stored",
          );
          throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
            code: "telegram.processing_failed",
            message: "Update could not be processed",
          });
        },
      );
      if (!stored) return c.json({ received: true, stored: false }, 200);

      const task = async () => {
        // Post-stream work (usage writes) stays inside the turn's lifetime.
        const pending: Array<Promise<unknown>> = [];
        try {
          await runTelegramTurn(channel, stored, (work) => {
            pending.push(work);
          });
        } finally {
          await Promise.allSettled(pending);
        }
      };
      if (options.schedule) options.schedule(task);
      else if (!scheduleWithContext(c, task)) runDetached(task);
      return c.json({ received: true, stored: true }, 200);
    });
}

export const telegramWebhookRouter = createTelegramWebhookRouter();

const connectSchema = z.object({
  agentId: z.string().trim().min(1).max(128),
  botToken: z
    .string()
    .trim()
    .regex(BOT_TOKEN_PATTERN, "Paste the token BotFather gave you"),
});

const memberAtLeast =
  (role: MemberRole) =>
  <P extends string>(
    c: Context<{ Variables: { user: User } }, P>,
    next: Next,
  ) =>
    enforceMembership({ organizationId: c.req.param("id") ?? "", role })(
      c,
      next,
    );

function actorOf(c: Context<{ Variables: { user: User } }>) {
  return {
    workspaceId: c.req.param("id") ?? "",
    userId: c.var.user.id,
    ...extractRequestAuditMeta(c),
  };
}

/** `/api/organizations/:id/channels/telegram`: bots (admins), images (members). */
export const telegramChannelRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get("/bots", memberAtLeast(MemberRole.ADMIN), async (c) =>
    c.json({
      bots: (await listTelegramChannels(c.req.param("id") ?? "")).map(
        serializeTelegramChannel,
      ),
      // Telegram needs a public URL to deliver to.
      webhookConfigured: Boolean(env.URL?.trim()),
    }),
  )
  .post(
    "/bots",
    memberAtLeast(MemberRole.ADMIN),
    validate("json", connectSchema),
    async (c) => {
      const row = await connectTelegramBot(actorOf(c), c.req.valid("json"));
      return c.json({ bot: serializeTelegramChannel(row) }, 201);
    },
  )
  .delete("/bots/:channelId", memberAtLeast(MemberRole.ADMIN), async (c) =>
    c.json({
      success: true,
      ...(await disconnectTelegramBot(actorOf(c), c.req.param("channelId"))),
    }),
  )
  .get(
    "/messages/:messageId/image",
    memberAtLeast(MemberRole.MEMBER),
    async (c) => {
      const image = await readTelegramImage(
        c.req.param("id") ?? "",
        c.req.param("messageId"),
      );
      return c.body(new Uint8Array(image.bytes), 200, {
        "content-type": image.mimeType,
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      });
    },
  );
