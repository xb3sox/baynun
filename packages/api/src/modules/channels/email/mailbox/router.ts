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
  validate,
} from "../../../../middleware";
import { extractRequestAuditMeta } from "../../../audit/service";
import { assertAgentInWorkspace } from "../../../chat/service";
import {
  createMailboxOAuthState,
  getMailboxOAuthConfig,
  isMailboxOAuthEnabled,
  MAILBOX_OAUTH_COOKIE_PATH,
  MAILBOX_OAUTH_NONCE_COOKIE,
  MAILBOX_OAUTH_STATE_TTL_SECONDS,
  mailboxOAuthNonceMatches,
  mailboxProviderSchema,
  mailboxRedirectUri,
  pkceChallenge,
  pkceVerifier,
  requireMailboxOAuthEnabled,
  verifyMailboxOAuthState,
} from "./config";
import { createMailboxAdapter, isMailboxProviderError } from "./providers";
import {
  createGoogleKeyResolver,
  graphValidationToken,
  parseGmailPushNotification,
  parseGraphNotifications,
  verifyGmailPushToken,
} from "./push-auth";
import { connectMailbox, listMailboxes, serializeMailbox } from "./service";
import {
  disconnectMailbox,
  ensureMailboxPush,
  scheduleMailboxTask,
  syncGmailMailbox,
  syncMailbox,
  verifyGraphNotifications,
} from "./sync";

import type { MailboxOAuthClient, MailboxOAuthConfig } from "./config";
import type { GoogleKeyResolver } from "./push-auth";
import type { MailboxRuntime } from "./sync";
import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

export interface MailboxRouterOptions extends MailboxRuntime {
  /** Google's Pub/Sub signing keys; tests pass a fixture key. */
  gmailKeyResolver?: GoogleKeyResolver;
}

/** One process-wide cache of Google's signing keys. */
let sharedKeyResolver: GoogleKeyResolver | null = null;
function defaultKeyResolver(): GoogleKeyResolver {
  sharedKeyResolver ??= createGoogleKeyResolver();
  return sharedKeyResolver;
}

/**
 * The runtime for one request: post-ack work stays alive through the
 * runtime's `waitUntil` (Next.js `after`) unless the caller injected one.
 */
function runtimeFor(c: Context, options: MailboxRouterOptions): MailboxRuntime {
  if (options.schedule) return options;
  let executionCtx: Context["executionCtx"] | null = null;
  try {
    executionCtx = c.executionCtx;
  } catch {
    // Node / test runtime: no execution context.
  }
  if (!executionCtx) return options;
  const ctx = executionCtx;
  return {
    ...options,
    schedule: (task) => ctx.waitUntil(task()),
  };
}

function unauthenticatedPush(): HttpException {
  return new HttpException(HttpStatusCode.UNAUTHORIZED, {
    code: "mailbox.unauthenticated_push",
    message: "This push is not signed for this deployment",
  });
}

const defaultAdapterFor = (client: MailboxOAuthClient) =>
  createMailboxAdapter(client);

function invalidState(message: string): HttpException {
  return new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: "mailbox.invalid_state",
    message,
  });
}

function notConfigured(): HttpException {
  return new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
    code: "mailbox.not_configured",
    message: "This mail provider is not configured",
  });
}

function requireConfig(): MailboxOAuthConfig {
  const config = getMailboxOAuthConfig();
  if (!config) throw notConfigured();
  return config;
}

const nonceCookie = (config: MailboxOAuthConfig) => ({
  path: MAILBOX_OAUTH_COOKIE_PATH,
  secure: config.baseUrl.startsWith("https://"),
  httpOnly: true,
  // The provider's redirect back is a top-level navigation: Lax sends it.
  sameSite: "Lax" as const,
});

const OAUTH_CODE_IN_URL =
  /(\/api\/channels\/email\/mailbox\/oauth\/callback\?[^\s]*?\bcode=)[^&#\s]*/g;

/** Request-log redaction: the OAuth code is a credential until used. */
export function redactMailboxOAuthCode(line: string): string {
  return line.replace(OAUTH_CODE_IN_URL, "$1[REDACTED]");
}

const callbackSchema = z.object({
  state: z.string().min(1).max(2048),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().max(256).optional(),
});

/** The verified OAuth state of a callback; 400 for anything else. */
function callbackState(c: Context) {
  const config = requireConfig();
  const parsed = callbackSchema.safeParse(c.req.query());
  const state = parsed.success
    ? verifyMailboxOAuthState(parsed.data.state, config.stateSecret)
    : null;
  if (!parsed.success || !state) {
    throw invalidState("Mailbox sign-in state is invalid or expired");
  }
  return { config, state, query: parsed.data };
}

/**
 * Public routes, `/api/channels/email/mailbox`: the OAuth redirect URI
 * registered on the Google and Microsoft apps. Signed in as the admin who
 * started it, in the browser that started it (nonce cookie), once.
 */
export function createMailboxOAuthRouter(options: MailboxRouterOptions = {}) {
  const adapterFor = options.adapterFor ?? defaultAdapterFor;
  return (
    new Hono()
      .use("/oauth/*", requireMailboxOAuthEnabled)
      // Gmail: Pub/Sub push, authenticated by Google's OIDC token. Acked once
      // verified; the mailbox syncs after the ack (Pub/Sub retries non-2xx).
      .post("/push/gmail", async (c) => {
        const push = getMailboxOAuthConfig()?.push?.gmail;
        // Flag off or no Gmail push: acked and dropped, read nothing. A
        // watch still live would otherwise be redelivered for days.
        if (!isMailboxOAuthEnabled() || !push) return c.body(null, 204);
        const isSigned = await verifyGmailPushToken(
          c.req.header("authorization"),
          {
            audience: push.audience,
            serviceAccountEmail: push.serviceAccountEmail,
            resolveKey: options.gmailKeyResolver ?? defaultKeyResolver(),
          },
        );
        if (!isSigned) throw unauthenticatedPush();
        const notification = parseGmailPushNotification(
          await c.req.json().catch(() => null),
        );
        // Malformed: acked, or Pub/Sub would redeliver it forever.
        if (notification) {
          const runtime = runtimeFor(c, options);
          scheduleMailboxTask(runtime, async () => {
            await syncGmailMailbox(notification, runtime);
          });
        }
        return c.body(null, 204);
      })
      // Outlook: Graph's validation handshake, then notifications carrying the
      // subscription's clientState.
      .post("/push/outlook", async (c) => {
        if (!isMailboxOAuthEnabled()) return c.body(null, 202);
        const validation = c.req.query("validationToken");
        if (validation !== undefined) {
          const token = graphValidationToken(validation);
          if (!token) throw unauthenticatedPush();
          return c.text(token, 200);
        }
        const notifications = parseGraphNotifications(
          await c.req.json().catch(() => null),
        );
        const { authentic, mailboxIds } =
          await verifyGraphNotifications(notifications);
        // 401 only when nothing was authentic; an authentic notification
        // with nothing to do (disabled mailbox, not "created") is acked.
        if (notifications.length > 0 && authentic === 0) {
          throw unauthenticatedPush();
        }
        const runtime = runtimeFor(c, options);
        for (const mailboxId of mailboxIds) {
          // A delta sync: what a lost notification missed is picked up too.
          scheduleMailboxTask(runtime, async () => {
            await syncMailbox(mailboxId, runtime);
          });
        }
        return c.body(null, 202);
      })
      .get(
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
              code: "mailbox.invalid_state",
              message: "Mailbox sign-in was started by a different user",
            });
          }
          const nonce = getCookie(c, MAILBOX_OAUTH_NONCE_COOKIE);
          deleteCookie(c, MAILBOX_OAUTH_NONCE_COOKIE, nonceCookie(config));
          if (!mailboxOAuthNonceMatches(state, nonce)) {
            throw invalidState(
              "Mailbox sign-in state was already used or not started here",
            );
          }
          const [org] = await db
            .select({ slug: organization.slug })
            .from(organization)
            .where(eq(organization.id, state.workspaceId))
            .limit(1);
          const back = (outcome: string) => {
            const path = org?.slug
              ? `/dashboard/${encodeURIComponent(org.slug)}/settings/channels`
              : "/dashboard";
            const search = new URLSearchParams({
              mailbox: outcome,
              provider: state.provider,
            });
            return c.redirect(`${config.baseUrl}${path}?${search}`, 302);
          };
          // The owner cancelled or declined the consent screen.
          if (!query.code || query.error) return back("denied");
          const client = config.clients[state.provider];
          if (!client) return back("failed");

          const outcome = await connectMailbox(
            config,
            state,
            adapterFor(client),
            { code: query.code },
            extractRequestAuditMeta(c),
          ).catch((error: unknown) => {
            logger.error(
              {
                provider: state.provider,
                code: isMailboxProviderError(error) ? error.code : undefined,
                error: (error as Error)?.name,
              },
              "Mailbox OAuth callback failed",
            );
            return null;
          });
          if (outcome?.status === "connected") {
            // Push starts after the redirect; renewal retries a failed start.
            const runtime = runtimeFor(c, options);
            const mailboxId = outcome.mailboxId;
            scheduleMailboxTask(runtime, async () => {
              await ensureMailboxPush(mailboxId, runtime);
            });
          }
          return back(outcome?.status ?? "failed");
        },
      )
  );
}

const startSchema = z.object({
  provider: mailboxProviderSchema,
  agentId: z.string().trim().min(1).max(128),
});

const adminOnly = <P extends string>(
  c: Context<{ Variables: { user: User } }, P>,
  next: Next,
) =>
  enforceMembership({
    organizationId: c.req.param("id") ?? "",
    role: MemberRole.ADMIN,
  })(c, next);

/**
 * Workspace routes, `/api/organizations/:id/channels/email/mailboxes`:
 * admins list, connect and disconnect mailboxes.
 */
export function createMailboxChannelRouter(options: MailboxRouterOptions = {}) {
  const adapterFor = options.adapterFor ?? defaultAdapterFor;
  return new Hono<{ Variables: { user: User } }>()
    .use(requireMailboxOAuthEnabled, enforceAuth, enforceVerifiedUserOnWrites)
    .get("/", adminOnly, async (c) => {
      const config = getMailboxOAuthConfig();
      return c.json({
        mailboxes: (await listMailboxes(c.req.param("id") ?? "")).map(
          serializeMailbox,
        ),
        // Connect buttons need the provider's OAuth app.
        providers: {
          gmail: Boolean(config?.clients.gmail),
          outlook: Boolean(config?.clients.outlook),
        },
      });
    })
    .post(
      "/oauth/start",
      adminOnly,
      validate("json", startSchema),
      async (c) => {
        const config = requireConfig();
        const { provider, agentId } = c.req.valid("json");
        const client = config.clients[provider];
        if (!client) throw notConfigured();
        const workspaceId = c.req.param("id") ?? "";
        await assertAgentInWorkspace(workspaceId, agentId);
        const { state, nonce } = createMailboxOAuthState(
          { workspaceId, userId: c.var.user.id, agentId, provider },
          config.stateSecret,
        );
        setCookie(c, MAILBOX_OAUTH_NONCE_COOKIE, nonce, {
          ...nonceCookie(config),
          maxAge: MAILBOX_OAUTH_STATE_TTL_SECONDS,
        });
        const url = adapterFor(client).buildAuthorizeUrl({
          state,
          codeChallenge: pkceChallenge(pkceVerifier(nonce, config.stateSecret)),
          redirectUri: mailboxRedirectUri(config),
        });
        return c.json({ url });
      },
    )
    .delete("/:mailboxId", adminOnly, async (c) => {
      const removed = await disconnectMailbox(
        c.req.param("id") ?? "",
        c.req.param("mailboxId"),
        { userId: c.var.user.id, ...extractRequestAuditMeta(c) },
        options,
      );
      if (!removed) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
        });
      }
      return c.body(null, 204);
    });
}

export const mailboxOAuthRouter = createMailboxOAuthRouter();
export const mailboxChannelRouter = createMailboxChannelRouter();
