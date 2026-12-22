import { createMiddleware } from "hono/factory";
/**
 * Gmail and Outlook mailboxes connected with OAuth (issue #523): the feature
 * flag, each provider's OAuth app, and the signed sign-in state. Ships dark:
 * every route answers 404 until EMAIL_MAILBOX_OAUTH_ENABLED=true, and a
 * provider without its OAuth app cannot be connected.
 */
import {
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import * as z from "zod";

import { NodeEnv } from "@workspace/shared/constants";

import { env } from "../../../../env";

export const MailboxProvider = {
  GMAIL: "gmail",
  OUTLOOK: "outlook",
} as const;

export type MailboxProvider =
  (typeof MailboxProvider)[keyof typeof MailboxProvider];

export const mailboxProviderSchema = z.enum([
  MailboxProvider.GMAIL,
  MailboxProvider.OUTLOOK,
]);

export interface MailboxOAuthClient {
  provider: MailboxProvider;
  clientId: string;
  clientSecret: string;
  /** Outlook only: Entra tenant ("common" when unset). */
  tenant?: string;
}

export interface GmailPushConfig {
  /** OIDC audience set on the Pub/Sub push subscription. */
  audience: string;
  /** Service account the push subscription authenticates as. */
  serviceAccountEmail: string;
  /** Topic `users.watch` publishes to: `projects/<p>/topics/<t>`. */
  topic: string;
}

export interface MailboxPushConfig {
  /** Null: Gmail push is not configured, every Gmail push is refused. */
  gmail: GmailPushConfig | null;
  outlookNotificationUrl: string;
}

export interface MailboxOAuthConfig {
  /** Public origin of this deployment, without a trailing slash. */
  baseUrl: string;
  /** Signs the sign-in state and derives its PKCE verifier. */
  stateSecret: string;
  clients: Partial<Record<MailboxProvider, MailboxOAuthClient>>;
  /** Push targets; unset in tests that only connect. */
  push?: MailboxPushConfig;
}

export const MAILBOX_OAUTH_COOKIE_PATH = "/api/channels/email/mailbox/oauth";
export const MAILBOX_CALLBACK_PATH = `${MAILBOX_OAUTH_COOKIE_PATH}/callback`;
export const MAILBOX_PUSH_GMAIL_PATH = "/api/channels/email/mailbox/push/gmail";
export const MAILBOX_PUSH_OUTLOOK_PATH =
  "/api/channels/email/mailbox/push/outlook";
export const MAILBOX_OAUTH_NONCE_COOKIE = "mailbox_oauth_nonce";
const STATE_TTL_MS = 10 * 60 * 1000;
export const MAILBOX_OAUTH_STATE_TTL_SECONDS = STATE_TTL_MS / 1000;

// Frozen HKDF label: changing it invalidates in-flight sign-ins only.
const STATE_KEY_INFO = "baynun-mailbox-oauth-state-v1";

let enabledTestOverride: boolean | null = null;
let configTestOverride: MailboxOAuthConfig | null | undefined;

/** On only with EMAIL_MAILBOX_OAUTH_ENABLED=true. */
export function isMailboxOAuthEnabled(): boolean {
  return (enabledTestOverride ?? env.EMAIL_MAILBOX_OAUTH_ENABLED) === true;
}

/** Test hook; ignored in production. */
export function setMailboxOAuthEnabledForTest(value: boolean | null): void {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) return;
  enabledTestOverride = value;
}

/** While the flag is off, answers exactly like a route that does not exist. */
export const requireMailboxOAuthEnabled = createMiddleware(async (c, next) => {
  if (!isMailboxOAuthEnabled()) return c.notFound();
  await next();
});

function client(
  provider: MailboxProvider,
  clientId: string | undefined,
  clientSecret: string | undefined,
  tenant?: string,
): MailboxOAuthClient | undefined {
  if (!clientId || !clientSecret) return undefined;
  return { provider, clientId, clientSecret, ...(tenant ? { tenant } : {}) };
}

/** OAuth apps of this deployment; null without a public URL or secret. */
export function getMailboxOAuthConfig(): MailboxOAuthConfig | null {
  if (configTestOverride !== undefined) return configTestOverride;
  const baseUrl = env.URL?.trim().replace(/\/+$/, "");
  const master = env.BETTER_AUTH_SECRET;
  if (!baseUrl || !master) return null;
  return {
    baseUrl,
    stateSecret: Buffer.from(
      hkdfSync("sha256", master, "", STATE_KEY_INFO, 32),
    ).toString("base64url"),
    clients: {
      gmail: client(
        MailboxProvider.GMAIL,
        env.GMAIL_OAUTH_CLIENT_ID,
        env.GMAIL_OAUTH_CLIENT_SECRET,
      ),
      outlook: client(
        MailboxProvider.OUTLOOK,
        env.OUTLOOK_OAUTH_CLIENT_ID,
        env.OUTLOOK_OAUTH_CLIENT_SECRET,
        env.OUTLOOK_OAUTH_TENANT ?? "common",
      ),
    },
    push: {
      gmail:
        env.GMAIL_PUSH_AUDIENCE &&
        env.GMAIL_PUSH_SERVICE_ACCOUNT &&
        env.GMAIL_PUBSUB_TOPIC
          ? {
              audience: env.GMAIL_PUSH_AUDIENCE,
              serviceAccountEmail: env.GMAIL_PUSH_SERVICE_ACCOUNT,
              topic: env.GMAIL_PUBSUB_TOPIC,
            }
          : null,
      outlookNotificationUrl: `${baseUrl}${MAILBOX_PUSH_OUTLOOK_PATH}`,
    },
  };
}

/** Test hook: a fixed config (null: unconfigured; undefined: from env). */
export function setMailboxOAuthConfigForTest(
  config: MailboxOAuthConfig | null | undefined,
): void {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) return;
  configTestOverride = config;
}

export function mailboxRedirectUri(config: MailboxOAuthConfig): string {
  return `${config.baseUrl}${MAILBOX_CALLBACK_PATH}`;
}

// ---------------------------------------------------------------------------
// OAuth state: signed, short-lived, bound to the user who started it
// ---------------------------------------------------------------------------

const stateSchema = z.object({
  workspaceId: z.string().min(1).max(128),
  userId: z.string().min(1).max(128),
  agentId: z.string().min(1).max(128),
  provider: mailboxProviderSchema,
  nonce: z.string().min(16).max(64),
  expiresAt: z.number().int().positive(),
});

export type MailboxOAuthState = z.infer<typeof stateSchema>;

function signState(payload: string, secret: string): Buffer {
  return createHmac("sha256", secret)
    .update(`mailbox-oauth:${payload}`, "utf8")
    .digest();
}

/** A signed state for the consent screen, and its nonce (the cookie). */
export function createMailboxOAuthState(
  input: Omit<MailboxOAuthState, "nonce" | "expiresAt">,
  secret: string,
  now: number = Date.now(),
): { state: string; nonce: string } {
  const nonce = randomBytes(16).toString("base64url");
  const content: MailboxOAuthState = {
    ...input,
    nonce,
    expiresAt: now + STATE_TTL_MS,
  };
  const payload = Buffer.from(JSON.stringify(content), "utf8").toString(
    "base64url",
  );
  return {
    state: `${payload}.${signState(payload, secret).toString("base64url")}`,
    nonce,
  };
}

/** The state's content; null when forged, malformed or expired. */
export function verifyMailboxOAuthState(
  rawState: string,
  secret: string,
  now: number = Date.now(),
): MailboxOAuthState | null {
  const [payload, signature, extra] = rawState.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const presented = Buffer.from(signature, "base64url");
  const expected = signState(payload, secret);
  if (
    presented.length !== expected.length ||
    !timingSafeEqual(presented, expected)
  ) {
    return null;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const parsed = stateSchema.safeParse(decoded);
  return parsed.success && parsed.data.expiresAt >= now ? parsed.data : null;
}

/** The callback's cookie carries the state's nonce (constant-time). */
export function mailboxOAuthNonceMatches(
  state: MailboxOAuthState,
  cookie: string | undefined,
): boolean {
  if (!cookie) return false;
  const left = Buffer.from(cookie, "utf8");
  const right = Buffer.from(state.nonce, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * PKCE verifier derived from the state's nonce: the callback recomputes it,
 * so nothing is stored between the start and the callback.
 */
export function pkceVerifier(nonce: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(`mailbox-pkce:${nonce}`, "utf8")
    .digest("base64url");
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}
