import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";
import { eq } from "@workspace/db";
import { organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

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
  extractClientIpFromContext,
  rateLimitIpKey,
  throwRateLimitExceeded,
} from "../../abuse/rate-limiter";
import { extractRequestAuditMeta } from "../../audit/service";
import { assertAgentInWorkspace } from "../../chat/service";
import { safeErrorInfo } from "../../whatsapp/service";
import {
  buildMetaOAuthUrl,
  createMetaOAuthState,
  getMetaAppConfig,
  isMetaSimulatorEnabled,
  META_OAUTH_COOKIE_PATH,
  META_OAUTH_NONCE_COOKIE,
  META_OAUTH_STATE_TTL_SECONDS,
  metaOAuthNonceMatches,
  verifyMetaOAuthState,
} from "./config";
import {
  confirmMetaPageSelection,
  connectSimulatedPage,
  disconnectMetaChannel,
  discardMetaPageSelection,
  getMetaPageSelection,
  listMetaChannels,
  receiveMetaWebhook,
  serializeMetaChannel,
  simulateMetaMessage,
  startMetaPageSelection,
  verifyMetaWebhookSubscription,
} from "./service";

import type { MetaAppConfig } from "./config";
import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

const VERIFY_ATTEMPTS_PER_IP_PER_MINUTE = 30;
const SIMULATIONS_PER_USER_PER_MINUTE = 10;
// Meta sends a numeric challenge; anything else is never reflected.
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** Runs post-ack work (AI turns, sends). Tests inject one they can await. */
export type MetaBackgroundScheduler = (task: () => Promise<void>) => void;

function logTurnFailure(error: unknown): void {
  logger.error(safeErrorInfo(error), "Meta turn failed");
}

const runDetached: MetaBackgroundScheduler = (task) => {
  void task().catch(logTurnFailure);
};

/** Keeps the turns alive after the ack through the runtime's `waitUntil`. */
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

function invalidState(message: string): HttpException {
  return new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: "meta.invalid_state",
    message,
  });
}

function notConfigured(): HttpException {
  return new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
    code: "meta.not_configured",
    message: "The Meta app is not configured",
  });
}

const OAUTH_CODE_IN_URL =
  /(\/api\/channels\/meta\/oauth\/callback\?[^\s]*?\bcode=)[^&#\s]*/g;

/** Request-log redaction: the OAuth code is a credential until used. */
export function redactMetaOAuthCode(line: string): string {
  return line.replace(OAUTH_CODE_IN_URL, "$1[REDACTED]");
}

const callbackSchema = z.object({
  state: z.string().min(1).max(2048),
  code: z.string().min(1).max(2048).optional(),
  error: z.string().max(256).optional(),
});

/** The verified OAuth state of a callback; 400 for anything else. */
function callbackState(c: Context) {
  const config = getMetaAppConfig();
  if (!config) throw notConfigured();
  const parsed = callbackSchema.safeParse(c.req.query());
  const state = parsed.success
    ? verifyMetaOAuthState(parsed.data.state, config.appSecret)
    : null;
  if (!parsed.success || !state) {
    throw invalidState("Meta sign-in state is invalid or expired");
  }
  return { config, state, query: parsed.data };
}

const nonceCookie = (config: MetaAppConfig) => ({
  path: META_OAUTH_COOKIE_PATH,
  secure: config.baseUrl.startsWith("https://"),
  httpOnly: true,
  // Meta's redirect back is a top-level navigation: Lax sends it.
  sameSite: "Lax" as const,
});

/**
 * Browser redirect target registered as the Meta app's OAuth redirect URI.
 * Auth is per route: the webhook next to it is signed, not signed in.
 */
const metaOAuthCallbackRouter = new Hono().get(
  "/oauth/callback",
  enforceAuth,
  (c, next) =>
    enforceMembership({
      organizationId: callbackState(c).state.workspaceId,
      role: MemberRole.ADMIN,
    })(c, next),
  async (c) => {
    const { config, state, query } = callbackState(c);
    if (state.userId !== c.var.user.id) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "meta.invalid_state",
        message: "Meta sign-in was started by a different user",
      });
    }
    // Single use, in the browser that started it: the nonce cookie goes.
    const nonce = getCookie(c, META_OAUTH_NONCE_COOKIE);
    deleteCookie(c, META_OAUTH_NONCE_COOKIE, nonceCookie(config));
    if (!metaOAuthNonceMatches(state, nonce)) {
      throw invalidState(
        "Meta sign-in state was already used or not started here",
      );
    }
    const [org] = await db
      .select({ slug: organization.slug })
      .from(organization)
      .where(eq(organization.id, state.workspaceId))
      .limit(1);
    const back = (params: Record<string, string | number>) => {
      const search = new URLSearchParams(
        Object.entries(params).map(([k, v]) => [k, String(v)]),
      );
      const path = org?.slug
        ? `/dashboard/${encodeURIComponent(org.slug)}/settings/channels`
        : "/dashboard";
      return c.redirect(`${config.baseUrl}${path}?${search}`, 302);
    };
    // The owner cancelled or declined the dialog.
    if (!query.code || query.error) return back({ meta: "denied" });

    // A top-level navigation: any failure goes back to the Channels page,
    // where the admin ticks the Pages to connect.
    const outcome = await startMetaPageSelection(config, state, {
      code: query.code,
    }).catch((error: unknown) => {
      logger.error(safeErrorInfo(error), "Meta OAuth callback failed");
      return null;
    });
    if (!outcome) return back({ meta: "failed" });
    if (outcome.status !== "select") return back({ meta: outcome.status });
    return back({ meta: "select", selection: outcome.selectionId });
  },
);

/**
 * Public Meta routes, `/api/channels/meta`: the app-wide webhook (`GET` is
 * Meta's verification handshake, `POST` the signed DM receiver) and the
 * OAuth callback. The 200 ack goes out once DMs are stored; AI turns and
 * sends run after it. A non-200 makes Meta redeliver; a stored DM is then a
 * no-op.
 */
export function createMetaWebhookRouter(
  options: { schedule?: MetaBackgroundScheduler } = {},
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
            key: `meta:verify:ip:${ipKey}`,
            limit: VERIFY_ATTEMPTS_PER_IP_PER_MINUTE,
            windowMs: 60_000,
          },
        ]);
        if (!outcome.allowed && outcome.exceeded) {
          throwRateLimitExceeded(outcome.exceeded);
        }
      }
      const token = c.req.query("hub.verify_token");
      const challenge = c.req.query("hub.challenge");
      if (
        c.req.query("hub.mode") === "subscribe" &&
        token &&
        token.length <= 256 &&
        challenge &&
        CHALLENGE_PATTERN.test(challenge) &&
        verifyMetaWebhookSubscription(token)
      ) {
        return c.text(challenge, 200);
      }
      return c.text("Forbidden", 403);
    })
    .post("/webhook", async (c) => {
      const signature = c.req.header("x-hub-signature-256");
      if (!signature || signature.length > 256) {
        throw new HttpException(HttpStatusCode.UNAUTHORIZED, {
          code: "meta.invalid_signature",
          message: "Invalid or missing webhook signature",
        });
      }
      // The HMAC covers the exact bytes Meta sent, never a re-serialization;
      // they are parsed only once it verifies.
      const rawBody = Buffer.from(await c.req.arrayBuffer());
      const receipt = await receiveMetaWebhook({
        rawBody,
        signature,
      }).catch((error: unknown) => {
        if (error instanceof HttpException) throw error;
        logger.error(safeErrorInfo(error), "Meta webhook failed");
        throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
          code: "meta.processing_failed",
          message: "Webhook could not be processed",
        });
      });
      if (receipt.turns.length > 0) {
        const turns = receipt.turns;
        const task = async () => {
          const pending: Array<Promise<unknown>> = [];
          // Sequential: replies keep the customer's message order.
          for (const turn of turns) {
            try {
              await turn((work) => {
                pending.push(work);
              });
            } catch (error) {
              logTurnFailure(error);
            }
          }
          await Promise.allSettled(pending);
        };
        if (options.schedule) options.schedule(task);
        else if (!scheduleWithContext(c, task)) runDetached(task);
      }
      if (receipt.failed > 0) {
        throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
          code: "meta.processing_failed",
          message: "Webhook could not be processed",
        });
      }
      return c.json({ received: true }, 200);
    })
    .route("/", metaOAuthCallbackRouter);
}

export const metaWebhookRouter = createMetaWebhookRouter();

// ---------------------------------------------------------------------------
// Workspace routes: /api/organizations/:id/channels/meta
// ---------------------------------------------------------------------------

const agentIdSchema = z.string().trim().min(1).max(128);

const startSchema = z.object({ agentId: agentIdSchema });

const selectionSchema = z.object({
  pageIds: z
    .array(z.string().regex(/^\d{1,32}$/, "Must be a numeric id"))
    .max(500),
});

const simulatedPageSchema = z.object({
  agentId: agentIdSchema,
  pageName: z.string().trim().max(100).optional(),
  withInstagram: z.boolean().default(true),
});

const simulateSchema = z.object({
  channelId: z.string().trim().min(1).max(128),
  platform: z.enum(["messenger", "instagram"]),
  senderId: z
    .string()
    .trim()
    .regex(/^\d{5,32}$/, "Must be a numeric id")
    .optional(),
  text: z.string().trim().min(1).max(2000),
});

const adminOnly = <P extends string>(
  c: Context<{ Variables: { user: User } }, P>,
  next: Next,
) =>
  enforceMembership({
    organizationId: c.req.param("id") ?? "",
    role: MemberRole.ADMIN,
  })(c, next);

/** With the simulator off, its routes do not exist. */
const simulatorGate = async (c: Context, next: Next) => {
  if (!isMetaSimulatorEnabled()) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
    });
  }
  await next();
};

function actorOf(c: Context<{ Variables: { user: User } }>) {
  return {
    workspaceId: c.req.param("id") ?? "",
    userId: c.var.user.id,
    ...extractRequestAuditMeta(c),
  };
}

/** Pages and simulator (admins and owners). */
export const metaChannelRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get("/pages", adminOnly, async (c) =>
    c.json({
      pages: (await listMetaChannels(c.req.param("id") ?? "")).map(
        serializeMetaChannel,
      ),
      // The Connect button needs the Meta app (and a public URL).
      oauthConfigured: getMetaAppConfig() !== null,
      simulatorEnabled: isMetaSimulatorEnabled(),
    }),
  )
  .post("/oauth/start", adminOnly, validate("json", startSchema), async (c) => {
    const config = getMetaAppConfig();
    if (!config) throw notConfigured();
    const workspaceId = c.req.param("id") ?? "";
    const { agentId } = c.req.valid("json");
    await assertAgentInWorkspace(workspaceId, agentId);
    const { state, nonce } = createMetaOAuthState(
      { workspaceId, userId: c.var.user.id, agentId },
      config.appSecret,
    );
    setCookie(c, META_OAUTH_NONCE_COOKIE, nonce, {
      ...nonceCookie(config),
      maxAge: META_OAUTH_STATE_TTL_SECONDS,
    });
    return c.json({ url: buildMetaOAuthUrl(config, state) });
  })
  // The Pages a sign-in returned, for the admin who signed in to tick.
  .get("/selections/:selectionId", adminOnly, async (c) =>
    c.json({
      selection: await getMetaPageSelection(
        actorOf(c),
        c.req.param("selectionId"),
      ),
    }),
  )
  .post(
    "/selections/:selectionId",
    adminOnly,
    validate("json", selectionSchema),
    async (c) =>
      c.json({
        outcome: await confirmMetaPageSelection(
          actorOf(c),
          c.req.param("selectionId"),
          c.req.valid("json").pageIds,
        ),
      }),
  )
  .delete("/selections/:selectionId", adminOnly, async (c) => {
    await discardMetaPageSelection(actorOf(c), c.req.param("selectionId"));
    return c.json({ success: true });
  })
  .delete("/pages/:channelId", adminOnly, async (c) =>
    c.json({
      success: true,
      ...(await disconnectMetaChannel(actorOf(c), c.req.param("channelId"))),
    }),
  )
  .post(
    "/simulator/pages",
    simulatorGate,
    adminOnly,
    validate("json", simulatedPageSchema),
    async (c) => {
      const row = await connectSimulatedPage(actorOf(c), c.req.valid("json"));
      return c.json({ page: serializeMetaChannel(row) }, 201);
    },
  )
  .post(
    "/simulate",
    simulatorGate,
    adminOnly,
    validate("json", simulateSchema),
    async (c) => {
      const outcome = await checkAndConsumeRateLimits([
        {
          scope: "session",
          key: `meta:simulate:user:${c.var.user.id}`,
          limit: SIMULATIONS_PER_USER_PER_MINUTE,
          windowMs: 60_000,
        },
      ]);
      if (!outcome.allowed && outcome.exceeded) {
        throwRateLimitExceeded(outcome.exceeded);
      }
      return c.json(
        await simulateMetaMessage({
          workspaceId: c.req.param("id") ?? "",
          ...c.req.valid("json"),
        }),
        200,
      );
    },
  );
