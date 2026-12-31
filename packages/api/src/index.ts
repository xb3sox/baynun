import { Hono } from "hono";
import { some } from "hono/combine";
import { cors } from "hono/cors";
import { csrf } from "hono/csrf";
import { logger as loggerMiddleware } from "hono/logger";

import {
  auth,
  registerTeamChangeRecorder,
  registerWorkspaceEraser,
} from "@workspace/auth/server";
import { logger } from "@workspace/shared/logger";
import { matchesPattern } from "@workspace/shared/utils";

import { localize, delay } from "./middleware";
import { requestBodyLimit } from "./modules/abuse/body-limit";
import { createGlobalIpRateLimitMiddleware } from "./modules/abuse/rate-limiter";
import { adminRouter } from "./modules/admin/router";
import { aiRouter } from "./modules/ai/router";
import { recordTeamChangeEvent } from "./modules/audit/team";
import { authRouter } from "./modules/auth/router";
import { avatarsRouter } from "./modules/avatars/router";
import { billingRouter } from "./modules/billing/router";
import { mailboxOAuthRouter } from "./modules/channels/email/mailbox/router";
import {
  emailInboundRouter,
  redactInboundToken,
} from "./modules/channels/email/router";
import { metaWebhookRouter } from "./modules/channels/meta/router";
import { telegramWebhookRouter } from "./modules/channels/telegram/router";
import { redactRequestLine } from "./modules/core/request-log";
import { demoPublicRouter } from "./modules/demo/router";
import {
  chatwootBotWebhookRouter,
  redactChatwootBotToken,
} from "./modules/escalation/chatwoot-bot/router";
import { escalationRouter } from "./modules/escalation/webhook";
import { googleDriveCallbackRouter } from "./modules/integrations/google-drive/router";
import { notionCallbackRouter } from "./modules/integrations/notion/router";
import { sallaPublicRouter } from "./modules/integrations/salla/router";
import { shopifyCallbackRouter } from "./modules/integrations/shopify/router";
import { shopifyWebhookRouter } from "./modules/integrations/shopify/webhooks";
import { zidPublicRouter } from "./modules/integrations/zid/router";
import { helpCenterRouter } from "./modules/knowledge/help-center-router";
import { organizationRouter } from "./modules/organization/router";
import { eraseWorkspaceForOwner } from "./modules/privacy/service";
import { mcpRouter } from "./modules/public-api/mcp";
import { publicV1Router } from "./modules/public-api/v1";
import { userRouter } from "./modules/user/router";
import { waitlistPublicRouter } from "./modules/waitlist/router";
import { whatsappWebhookRouter } from "./modules/whatsapp/webhook";
import { widgetRouter } from "./modules/widget/router";
import {
  healthRouter,
  monitor,
  readyRouter,
  statusRouter,
  workerHealthRouter,
} from "./monitor";
import { apiSecurityHeaders } from "./security-headers";
import { onError } from "./utils/on-error";
import { normalizeRequest } from "./utils/request";

import type { Context } from "hono";

// Issue #76: Better Auth's workspace delete erases files, rows and records
// the surviving audit event through the API (refused if never registered).
registerWorkspaceEraser(eraseWorkspaceForOwner);
// Issue #1076: invitations, role changes and removals go in the audit log.
registerTeamChangeRecorder(recordTeamChangeEvent);

const appRouter = new Hono()
  .basePath("/api")
  .use(normalizeRequest)
  .use(apiSecurityHeaders)
  .use(
    some(
      (c: Context) =>
        c.req.path.startsWith("/api/escalation/webhooks/") ||
        c.req.path === "/api/integrations/shopify/webhooks" ||
        c.req.path.startsWith("/api/escalation/unsubscribe/") ||
        // RFC 8058 one-click: mail clients post it without cookies or Origin.
        c.req.path === "/api/waitlist/unsubscribe" ||
        c.req.path === "/api/billing/email/unsubscribe" ||
        c.req.path === "/api/integrations/salla/webhook" ||
        c.req.path === "/api/integrations/zid/webhook" ||
        c.req.path.startsWith("/api/widget/") ||
        c.req.path.startsWith("/api/whatsapp/") ||
        c.req.path.startsWith("/api/channels/email/inbound/") ||
        // Mailbox push (#523): signed by Google / carries Graph's clientState.
        c.req.path.startsWith("/api/channels/email/mailbox/push/") ||
        c.req.path.startsWith("/api/channels/chatwoot/bot/") ||
        c.req.path.startsWith("/api/channels/telegram/webhook/") ||
        c.req.path === "/api/channels/meta/webhook" ||
        // Bearer API keys, never cookies: nothing for CSRF to ride on.
        c.req.path.startsWith("/api/v1/"),
      csrf({
        origin: (origin, c) =>
          [...auth.options.trustedOrigins, new URL(c.req.url).origin].some(
            (trustedOrigin) => matchesPattern(origin, trustedOrigin),
          ),
      }),
    ),
  )
  .use(
    some(
      (c: Context) => c.req.path.startsWith("/api/widget/"),
      cors({
        origin: (origin, c) => {
          if (!origin) return null;
          const trusted = [
            ...auth.options.trustedOrigins,
            new URL(c.req.url).origin,
          ];
          return trusted.some((t) => matchesPattern(origin, t)) ? origin : null;
        },
        allowHeaders: ["Content-Type", "Authorization"],
        exposeHeaders: [
          "Retry-After",
          "X-RateLimit-Scope",
          "X-RateLimit-Limit",
          "X-RateLimit-Remaining",
          "X-RateLimit-Reset",
          "X-Spend-Cap-Exceeded",
        ],
        maxAge: 3600,
        credentials: true,
      }),
    ),
  )
  // Liveness answers before the database-backed rate limiter, so a shared
  // probe IP is never throttled and a slow database never delays it.
  .route("/health", healthRouter)
  .use(createGlobalIpRateLimitMiddleware())
  .use(requestBodyLimit)
  .use(
    loggerMiddleware((line, ...rest) =>
      logger.info(
        redactRequestLine(redactChatwootBotToken(redactInboundToken(line))),
        ...rest,
      ),
    ),
  )
  .use(delay)
  .use(localize)
  .use(monitor.middleware)
  .route("/ready", readyRouter)
  .route("/worker-health", workerHealthRouter)
  .route("/status", statusRouter)
  .route("/admin", adminRouter)
  .route("/ai", aiRouter)
  .route("/auth", authRouter)
  .route("/avatars", avatarsRouter)
  .route("/billing", billingRouter)
  .route("/channels/email/mailbox", mailboxOAuthRouter)
  .route("/channels/email", emailInboundRouter)
  .route("/channels/chatwoot", chatwootBotWebhookRouter)
  .route("/channels/telegram", telegramWebhookRouter)
  .route("/channels/meta", metaWebhookRouter)
  .route("/demo", demoPublicRouter)
  .route("/escalation", escalationRouter)
  .route("/help", helpCenterRouter)
  .route("/integrations/salla", sallaPublicRouter)
  .route("/integrations/zid", zidPublicRouter)
  .route("/integrations/shopify/webhooks", shopifyWebhookRouter)
  .route("/integrations/shopify", shopifyCallbackRouter)
  .route("/integrations/notion", notionCallbackRouter)
  .route("/integrations/google-drive", googleDriveCallbackRouter)
  .route("/organizations", organizationRouter)
  .route("/user", userRouter)
  .route("/v1/mcp", mcpRouter)
  .route("/v1", publicV1Router)
  .route("/waitlist", waitlistPublicRouter)
  .route("/whatsapp", whatsappWebhookRouter)
  .route("/widget", widgetRouter)
  .onError(onError);

type AppRouter = typeof appRouter;

export type { AppRouter };
export { appRouter };
